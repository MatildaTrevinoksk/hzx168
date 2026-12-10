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

function probeHttps(host, { timeoutMs = 8000 } = {}) {
  const name = String(host || '').trim().toLowerCase();
  if (!name || logic.protectedApex(name)) return Promise.resolve({ ok: false, error: 'protected' });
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
      const authorized = socket.authorized === true;
      const error = authorized ? '' : String(socket.authorizationError || 'certificate rejected');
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

async function waitForTxt(name, value, { timeoutMs = 90000, resolverImpl } = {}) {
  const resolver = resolverImpl || new dns.Resolver();
  if (!resolverImpl && typeof resolver.setServers === 'function') {
    try { resolver.setServers(['1.1.1.1', '8.8.8.8']); } catch (_) { /* use the default resolver */ }
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const records = await resolver.resolveTxt(name);
      const flat = (records || []).map((parts) => (Array.isArray(parts) ? parts.join('') : String(parts)));
      if (flat.includes(value)) return;
    } catch (_) { /* not visible yet */ }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  throw new Error('ACME TXT 记录尚未公开生效：' + name);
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

async function applyIssuedCert({ apex, middle, fullchain, privkey, serveRoot } = {}) {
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
  await run('nginx', ['-t'], { timeout: 30000 });
  await run('systemctl', ['reload', 'nginx'], { timeout: 30000 });
  return { ok: true, nginx: paths.nginx };
}

module.exports = {
  CERT_DIR,
  NGINX_DIR,
  certPaths,
  probeHttps,
  createAccountKey,
  waitForTxt,
  issueCertificate,
  applyIssuedCert,
};
