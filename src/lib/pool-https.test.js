'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cloudflare = require('./cloudflare');
const logic = require('./domain-pool-logic');

test('a prepared certificate covers the two-label host that will be handed out', () => {
  const names = logic.certificateNames('chcn-milansport.com', 'wmo');
  assert.deepEqual(names, ['*.wmo.chcn-milansport.com', 'chcn-milansport.com']);
  assert.equal(names.includes('*.chcn-milansport.com'), false);
  assert.equal(logic.hostCoveredByCert('bjt.wmo.chcn-milansport.com', 'chcn-milansport.com', 'wmo'), true);
  assert.equal(logic.hostCoveredByCert('bjt.other.chcn-milansport.com', 'chcn-milansport.com', 'wmo'), false);
  assert.equal(logic.hostCoveredByCert('wmo.chcn-milansport.com', 'chcn-milansport.com', 'wmo'), false);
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
  assert.match(conf, /server_name \*\.wmo\.example\.com;/);
  assert.equal(conf.includes('hzx168'), false);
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
