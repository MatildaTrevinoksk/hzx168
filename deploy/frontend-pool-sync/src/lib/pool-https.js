
'use strict';

const crypto = require('crypto');
const dns = require('dns').promises;
const fs = require('fs');
const path = require('path');
const tls = require('tls');
const { execFile } = require('child_process');
const { promisify } = require('util');
const acme = require('acme-client');
const cloudflare = require('./cloudflare');
const logic = require('./domain-pool-logic');

const run = promisify(execFile);
const CERT_DIR = process.env.POOL_CERT_DIR || '/var/lib/hzx-pool-certs';
const NGINX_DIR = process.env.POOL_NGINX_DIR || '/etc/nginx/conf.d';

function certPaths(apex) {
  const dir = path.join(CERT_DIR, String(apex || '').trim().toLowerCase());
  return {
    dir,
    fullchain: path.join(dir, 'fullchain.pem'),
    privkey: path.join(dir, 'privkey.pem'),
    nginx: path.join(NGINX_DIR, 'hzx-pool-' + String(apex || '').trim().toLowerCase() + '.conf'),
  };
}

function flattenTxt(records) {
  return (records || []).map((parts) => {
    const text = Array.isArray(parts) ? parts.join('') : String(parts);
    return text.replace(/^"(.*)"$/, '$1');
  });
}

function probeHttps(host, { timeoutMs = 8000, connect } = {}) {
  const name = String(host || '').trim().toLowerCase();
  if (!name || logic.protectedApex(name)) return Promise.resolve({ ok: false, error: 'protected' });
  if (connect) return connect(name);
  return new Promise((resolve) => {
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      resolve(result);
    };
    const socket = tls.connect({
      host: name,
      port: 443,
      servername: name,
      timeout: timeoutMs,
    }, () => {
      const cert = socket.getPeerCertificate();
      const covers = logic.certCoversHost(cert, name);
      const authorized = socket.authorized === true && covers;
      const error = authorized ? '' : (covers ? String(socket.authorizationError || 'certificate rejected') : 'certificate name mismatch');
      socket.end();
      finish({ ok: authorized, error });
    });
    socket.on('error', (err) => finish({ ok: false, error: String((err && err.message) || err) }));
    socket.on('timeout', () => {
      socket.destroy();
      finish({ ok: false, error: 'timeout' });
    });
  });
}

const NETWORK_DNS = new Set(['ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEOUT']);

async function zoneNameServers(name, { resolveNs, resolve4 } = {}) {
  const nsLookup = resolveNs || ((host) => dns.resolveNs(host));
  const addressLookup = resolve4 || ((host) => dns.resolve4(host));
  let zone = String(name || '').replace(/\.$/, '').toLowerCase();
  while (zone.includes('.')) {
    try {
      const hosts = await nsLookup(zone);
      const ips = [];
      for (const host of hosts || []) {
        try {
          const found = await addressLookup(String(host).replace(/\.$/, ''));
          for (const ip of found || []) ips.push(ip);
        } catch (_) { /* this NS has no A record */ }
      }
      if (ips.length) return { zone, servers: ips };
    } catch (err) {
      const code = err && err.code;
      if (code && code !== 'ENOTFOUND' && code !== 'ENODATA' && code !== 'ESERVFAIL' && code !== 'EREFUSED') {
        /* The long name often has no NS of its own. Keep walking to the zone apex. */
      }
    }
    const dot = zone.indexOf('.');
    const next = dot === -1 ? '' : zone.slice(dot + 1);
    if (!next || next === zone) break;
    zone = next;
  }
  return { zone: '', servers: [] };
}

async function queryAuthoritativeTxt(name, servers) {
  const resolver = new dns.Resolver();
  resolver.setServers(servers);
  return resolver.resolveTxt(name);
}

/**
 * Public resolvers cache a miss for this zone's SOA minimum, 1800 seconds.
 * Asking 1.1.1.1 or 8.8.8.8 before the TXT exists hides the record for half
 * an hour, which is why a 90 second wait expired even after Cloudflare had
 * stored it. Ask the zone's own nameservers, and never a recursive cache.
 */
async function waitForTxt(name, value, options = {}) {
  const timeoutMs = options.timeoutMs == null ? 60000 : options.timeoutMs;
  const lookup = options.zoneNameServers || zoneNameServers;
  const query = options.queryTxt || queryAuthoritativeTxt;
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const deadline = Date.now() + timeoutMs;
  let networkFailures = 0;
  while (Date.now() < deadline) {
    let servers = [];
    try {
      const found = await lookup(name);
      servers = (found && found.servers) || [];
    } catch (_) {
      servers = [];
    }
    if (servers.length) {
      try {
        const records = await query(name, servers);
        if (flattenTxt(records).includes(value)) return;
      } catch (err) {
        if (NETWORK_DNS.has(err && err.code)) {
          networkFailures += 1;
          if (networkFailures >= 2) {
            await sleep(options.propagationMs == null ? 15000 : options.propagationMs);
            return;
          }
        }
      }
    }
    if (Date.now() >= deadline) break;
    await sleep(2000);
  }
  throw new Error('ACME TXT 记录尚未在权威 DNS 生效：' + name);
}

async function createAccountKey() {
  const key = await acme.crypto.createPrivateKey();
  return Buffer.isBuffer(key) ? key.toString('utf8') : String(key || '');
}

async function issueCertificate({
  apex,
  middle,
  zoneId,
  token,
  accountKeyPem,
  email,
  directoryUrl,
  upsertTxt,
  removeTxt,
  waitTxt,
} = {}) {
  const names = logic.certificateNames(apex, middle);
  if (!names.length) {
    const err = new Error('该域名不签发池证书');
    err.status = 400;
    throw err;
  }
  const writeTxt = upsertTxt || ((args) => cloudflare.upsertTxtRecord({ ...args, token, zoneId }));
  const dropTxt = removeTxt || ((args) => cloudflare.deleteRecord({ ...args, token, zoneId }));
  const wait = waitTxt || waitForTxt;
  const client = new acme.Client({
    directoryUrl: directoryUrl || process.env.POOL_ACME_DIRECTORY || acme.directory.letsencrypt.production,
    accountKey: accountKeyPem,
  });
  const [key, csr] = await acme.crypto.createCsr({ altNames: names });
  const recordIds = [];
  let certificate;
  try {
    certificate = await client.auto({
      csr,
      email: email || process.env.POOL_ACME_EMAIL || 'admin@hzx188.cc',
      termsOfServiceAgreed: true,
      challengePriority: ['dns-01'],
      skipChallengeVerification: true,
      challengeCreateFn: async (authz, challenge, keyAuthorization) => {
        const recordName = logic.dnsChallengeName(authz.identifier && authz.identifier.value);
        const saved = await writeTxt({ name: recordName, content: keyAuthorization });
        if (saved && saved.id) recordIds.push(saved.id);
        await wait(recordName, keyAuthorization);
      },
      challengeRemoveFn: async () => {},
    });
  } finally {
    for (const id of recordIds) {
      await dropTxt({ recordId: id }).catch(() => {});
    }
  }
  const fullchain = Buffer.isBuffer(certificate) ? certificate.toString('utf8') : String(certificate || '');
  const privkey = Buffer.isBuffer(key) ? key.toString('utf8') : String(key || '');
  let notAfter = null;
  try {
    notAfter = new Date(new crypto.X509Certificate(fullchain).validTo);
  } catch (_) {
    notAfter = null;
  }
  return { apex: String(apex).trim().toLowerCase(), middle, names, fullchain, privkey, notAfter };
}

function writeOneCert({ apex, middle, fullchain, privkey, serveRoot } = {}) {
  const root = String(apex || '').trim().toLowerCase();
  if (logic.protectedApex(root) || !logic.certificateNames(root, middle).length) {
    return { ok: false, skipped: true };
  }
  const paths = certPaths(root);
  fs.mkdirSync(paths.dir, { recursive: true });
  fs.writeFileSync(paths.fullchain, String(fullchain || ''), { mode: 0o644 });
  fs.writeFileSync(paths.privkey, String(privkey || ''), { mode: 0o600 });
  const conf = logic.poolNginxConf({
    apex: root,
    middle,
    certPath: paths.fullchain,
    keyPath: paths.privkey,
    serveRoot: serveRoot === true,
  });
  if (!conf) return { ok: false, skipped: true };
  fs.mkdirSync(NGINX_DIR, { recursive: true });
  const tmp = paths.nginx + '.tmp';
  fs.writeFileSync(tmp, conf);
  fs.renameSync(tmp, paths.nginx);
  return { ok: true, nginx: paths.nginx };
}

function writeRejectServer() {
  fs.mkdirSync(NGINX_DIR, { recursive: true });
  const file = path.join(NGINX_DIR, '00-hzx-pool-reject.conf');
  fs.writeFileSync(file, logic.rejectHandshakeNginxConf());
  return file;
}

async function reloadNginx() {
  await run('nginx', ['-t'], { timeout: 30000 });
  await run('systemctl', ['reload', 'nginx'], { timeout: 30000 });
}

async function applyIssuedCerts(list, { reload = true } = {}) {
  const rejectFile = writeRejectServer();
  let installed = 0;
  for (const item of list || []) {
    const written = writeOneCert(item);
    if (written && written.ok) installed += 1;
  }
  if (reload) {
    try {
      await reloadNginx();
    } catch (err) {
      if (fs.existsSync(rejectFile)) fs.unlinkSync(rejectFile);
      throw err;
    }
  }
  return { ok: true, installed, rejectFile };
}

async function issueHttp01(host, { webroot, email, runImpl } = {}) {
  const args = logic.http01CertbotArgs(host, { webroot, email });
  if (!args.length) return { ok: false, skipped: true, host: String(host || '') };
  const exec = runImpl || run;
  await exec('certbot', args, { timeout: 180000 });
  const name = String(host).trim().toLowerCase();
  return {
    ok: true,
    host: name,
    certPath: '/etc/letsencrypt/live/' + name + '/fullchain.pem',
    keyPath: '/etc/letsencrypt/live/' + name + '/privkey.pem',
  };
}


function writeJumpOnlyHostConf({ host, certPath, keyPath } = {}) {
  const name = String(host || '').trim().toLowerCase();
  const conf = logic.jumpOnlyHostNginxConf({ host: name, certPath, keyPath });
  if (!conf) return { ok: false, skipped: true };
  fs.mkdirSync(NGINX_DIR, { recursive: true });
  const file = path.join(NGINX_DIR, 'hzx-pool-host-' + name + '.conf');
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, conf);
  fs.renameSync(tmp, file);
  return { ok: true, nginx: file, jumpOnly: true };
}

function writeExactHostConf({ host, certPath, keyPath } = {}) {
  const name = String(host || '').trim().toLowerCase();
  const conf = logic.exactHostNginxConf({ host: name, certPath, keyPath });
  if (!conf) return { ok: false, skipped: true };
  fs.mkdirSync(NGINX_DIR, { recursive: true });
  const file = path.join(NGINX_DIR, 'hzx-pool-host-' + name + '.conf');
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, conf);
  fs.renameSync(tmp, file);
  return { ok: true, nginx: file };
}

async function applyIssuedCert(item) {
  return applyIssuedCerts([item]);
}

module.exports = {
  CERT_DIR,
  NGINX_DIR,
  certPaths,
  probeHttps,
  flattenTxt,
  zoneNameServers,
  createAccountKey,
  waitForTxt,
  issueCertificate,
  applyIssuedCert,
  applyIssuedCerts,
  issueHttp01,
  writeExactHostConf,
  writeJumpOnlyHostConf,
  reloadNginx,
};

