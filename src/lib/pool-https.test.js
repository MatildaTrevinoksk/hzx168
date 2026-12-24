
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cloudflare = require('./cloudflare');
const logic = require('./domain-pool-logic');
const poolHttps = require('./pool-https');

test('a prepared certificate covers the two-label host that will be handed out', () => {
  const names = logic.certificateNames('chcn-milansport.com', 'wmo');
  assert.deepEqual(names, ['*.wmo.chcn-milansport.com', '*.chcn-milansport.com', 'chcn-milansport.com']);
  assert.equal(names.includes('*.chcn-milansport.com'), true);
  assert.equal(logic.hostCoveredByCert('bjt.wmo.chcn-milansport.com', 'chcn-milansport.com', 'wmo'), true);
  assert.equal(logic.hostCoveredByCert('bjt.other.chcn-milansport.com', 'chcn-milansport.com', 'wmo'), false);
  assert.equal(logic.hostCoveredByCert('wmo.chcn-milansport.com', 'chcn-milansport.com', 'wmo'), true);
  assert.equal(logic.dnsChallengeName('*.wmo.chcn-milansport.com'), '_acme-challenge.wmo.chcn-milansport.com');
  assert.equal(logic.dnsChallengeName('chcn-milansport.com'), '_acme-challenge.chcn-milansport.com');
  assert.equal(logic.probeHost('chcn-milansport.com', 'wmo'), 'chk.wmo.chcn-milansport.com');
});

test('an existing site middle is reused so its hostname is already on the certificate', () => {
  const middle = logic.chooseCertMiddle({
    certMiddle: '',
    siteMiddles: ['wmo', 'wmo', 'abc'],
    admissionMiddle: 'zzz',
  });
  assert.equal(middle, 'wmo');
  const built = logic.buildSiteHost('chcn-milansport.com', () => 0, { middle });
  assert.equal(built.host, 'aaa.wmo.chcn-milansport.com');
  assert.equal(built.url, 'https://aaa.wmo.chcn-milansport.com');
  assert.equal(logic.hostCoveredByCert(built.host, 'chcn-milansport.com', middle), true);
});

test('建站 never starts a certificate application', () => {
  const waiting = logic.siteBuildPlan({
    apex: 'example.com',
    usable: true,
    status: 'active',
    wechatState: 'safe',
    httpsReady: false,
    certMiddle: 'wmo',
  });
  assert.equal(waiting.build, false);
  assert.equal(waiting.issueCert, false);
  const ready = logic.siteBuildPlan({
    apex: 'example.com',
    usable: true,
    status: 'active',
    wechatState: 'safe',
    httpsReady: true,
    certMiddle: 'wmo',
    admittedLevel: 'third',
  });
  assert.equal(ready.build, true);
  assert.equal(ready.issueCert, false);
  assert.equal(ready.middle, 'wmo');
  assert.equal(logic.isUsableSite({
    host: 'bjt.wmo.example.com',
    url: 'https://bjt.wmo.example.com',
    wechatState: 'safe',
    status: 'active',
    httpsOk: false,
  }), false);
  assert.equal(logic.isUsableSite({
    host: 'bjt.wmo.example.com',
    url: 'https://bjt.wmo.example.com',
    wechatState: 'safe',
    status: 'active',
    httpsOk: true,
  }), true);
});

test('hzx168.cc is not given a pool certificate or a 443 server', () => {
  assert.deepEqual(logic.certificateNames('hzx168.cc', 'wmo'), []);
  assert.equal(logic.poolNginxConf({
    apex: 'hzx168.cc',
    middle: 'wmo',
    certPath: '/tmp/fullchain.pem',
    keyPath: '/tmp/privkey.pem',
  }), '');
  const conf = logic.poolNginxConf({
    apex: 'example.com',
    middle: 'wmo',
    certPath: '/var/lib/hzx-pool-certs/example.com/fullchain.pem',
    keyPath: '/var/lib/hzx-pool-certs/example.com/privkey.pem',
  });
  assert.match(conf, /listen 443 ssl http2;/);
  assert.match(conf, /server_name \*\.wmo\.example\.com \*\.example\.com;/);
  assert.equal(conf.includes('default_server'), false);
  assert.equal(conf.includes('hzx168'), false);
  const reject = logic.rejectHandshakeNginxConf();
  assert.match(reject, /listen 443 ssl default_server;/);
  assert.match(reject, /ssl_reject_handshake on;/);
  assert.equal(reject.includes('ssl_certificate'), false);
  assert.equal(logic.certCoversHost(
    { subjectaltname: 'DNS:*.wmo.chcn-milansport.com, DNS:chcn-milansport.com' },
    'bjt.wmo.chcn-milansport.com',
  ), true);
  assert.equal(logic.certCoversHost(
    { subjectaltname: 'DNS:*.wmo.chcn-milansport.com, DNS:chcn-milansport.com' },
    'mu8.8gf.chcn-fanyasports.com',
  ), false);
  const recent = Date.now();
  const retry = logic.domainsNeedingCert([
    {
      apex: 'slow.com',
      usable: true,
      status: 'active',
      wechatState: 'safe',
      httpsStatus: 'failed',
      certPem: '',
      httpsCheckedAt: recent - 30 * 1000,
    },
    {
      apex: 'again.com',
      usable: true,
      status: 'active',
      wechatState: 'safe',
      httpsStatus: 'failed',
      certPem: '',
      httpsCheckedAt: recent - 3 * 60 * 1000,
    },
  ], recent);
  assert.deepEqual(retry.map((row) => row.apex), ['again.com']);
  const now = Date.now();
  const needing = logic.domainsNeedingCert([
    { apex: 'hzx168.cc', usable: true, status: 'active', wechatState: 'safe', httpsStatus: '', certPem: '' },
    { apex: 'example.com', usable: true, status: 'active', wechatState: 'safe', httpsStatus: 'pending', certPem: '' },
    { apex: 'ready.com', usable: true, status: 'active', wechatState: 'safe', httpsStatus: '', certPem: '' },
  ], now);
  assert.deepEqual(needing.map((row) => row.apex), ['ready.com']);
});

test('wildcard pool DNS stays grey-cloud', async () => {
  let body = null;
  await cloudflare.upsertAddressRecord({
    token: 'cf-token-secret-value',
    zoneId: 'z'.repeat(32),
    name: '*.wmo.example.com',
    content: '191.124.5.95',
    fetchImpl: async (url, options) => {
      body = options.body ? JSON.parse(options.body) : null;
      if ((options.method || 'GET') === 'GET') {
        return { ok: true, status: 200, text: async () => JSON.stringify({ success: true, result: [] }) };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ success: true, result: { id: 'wild' } }) };
    },
  });
  assert.equal(body.name, '*.wmo.example.com');
  assert.equal(body.type, 'A');
  assert.equal(body.proxied, false);
  assert.equal(body.content, '191.124.5.95');
});

test('TXT visibility uses the zone nameservers and does not ask a public recursive cache', async () => {
  const queries = [];
  let attempts = 0;
  await poolHttps.waitForTxt('_acme-challenge.8gf.chcn-fanyasports.com', 'digest-value', {
    timeoutMs: 20000,
    propagationMs: 0,
    sleep: async () => {},
    zoneNameServers: async () => ({ zone: 'chcn-fanyasports.com', servers: ['172.64.34.23'] }),
    queryTxt: async (name, servers) => {
      queries.push({ name, servers });
      attempts += 1;
      if (attempts < 2) {
        const err = new Error('not found');
        err.code = 'ENOTFOUND';
        throw err;
      }
      return [['digest-value']];
    },
  });
  assert.equal(queries.length, 2);
  assert.deepEqual(queries[0].servers, ['172.64.34.23']);
  assert.equal(queries.some((item) => item.servers.includes('1.1.1.1') || item.servers.includes('8.8.8.8')), false);
});

test('an already-built host gets an exact HTTP-01 certificate, not a wildcard', () => {
  const hosts = [
    'bjt.wmo.chcn-milansport.com',
    'mu8.8gf.chcn-fanyasports.com',
    'qap.jer.app-bggame.com',
    'dg5.zgn.app-fanya.com',
    '9u7.j69.app-jiangnanapp.com',
    '4x0.vlk.chcn-milansports.com',
  ];
  for (const host of hosts) {
    const args = logic.http01CertbotArgs(host);
    assert.deepEqual(args.slice(0, 6), ['certonly', '--webroot', '-w', '/var/www/acme', '-d', host]);
    assert.equal(args.includes('--dns-cloudflare'), false);
    assert.equal(args.some((part) => String(part).includes('*')), false);
    const conf = logic.exactHostNginxConf({
      host,
      certPath: '/etc/letsencrypt/live/' + host + '/fullchain.pem',
      keyPath: '/etc/letsencrypt/live/' + host + '/privkey.pem',
    });
    assert.match(conf, new RegExp('server_name ' + host.replace(/\./g, '\\.') + ';'));
    assert.equal(conf.includes('default_server'), false);
    assert.equal(conf.includes('*.wmo'), false);
  }
  assert.deepEqual(logic.http01CertbotArgs('hzx168.cc'), []);
  assert.deepEqual(logic.http01CertbotArgs('www.hzx168.cc'), []);
  assert.equal(logic.rejectHandshakeNginxConf().includes('ssl_reject_handshake on'), true);
});

test('certificate preparation runs more than one domain at a time', async () => {
  let active = 0;
  let maxActive = 0;
  const seen = [];
  await logic.mapWithConcurrency([1, 2, 3, 4, 5, 6], logic.CERT_PREP_CONCURRENCY, async (item) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 20));
    seen.push(item);
    active -= 1;
  });
  assert.deepEqual(seen.sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
  assert.ok(maxActive > 1);
  assert.ok(maxActive <= logic.CERT_PREP_CONCURRENCY);
});

