'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cloudflare = require('./cloudflare');
const logic = require('./domain-pool-logic');

const TOKEN = 'cf-token-secret-value';
const IP = '191.124.5.95';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'domain-pool-test-secret';
process.env.WECHAT_COPY_DETECT_URL = process.env.WECHAT_COPY_DETECT_URL || 'https://detect.example/check';

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

test('cloudflare token is encrypted at rest and the admin view returns the full value', () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'domain-pool-test-secret';
  const domainPool = require('./domain-pool');
  const plain = 'cf-live-token-abcdef123456';
  const stored = domainPool.encryptSecret(plain);
  assert.notEqual(stored, plain);
  assert.equal(stored.includes(plain), false);
  assert.equal(domainPool.decryptSecret(stored), plain);
  const view = domainPool.presentAdminToken(domainPool.decryptSecret(stored));
  assert.equal(view.token, plain);
  assert.equal(view.tokenConfigured, true);
  assert.equal(domainPool.presentAdminToken('').token, '');
  assert.equal(domainPool.presentAdminToken('').tokenConfigured, false);
});

test('hzx168.cc can be imported and DNS is only the third-level host', async () => {
  assert.equal(logic.validApex('hzx168.cc'), 'hzx168.cc');
  assert.equal(logic.validApex('HZX168.CC'), 'hzx168.cc');
  assert.equal(logic.validApex('hzx188.cc'), '');
  assert.equal(logic.validApex('www.hzx188.cc'), '');
  assert.equal(logic.validApex('localhost'), '');

  process.env.PUBLIC_ORIGIN = 'https://hzx168.cc';
  const domainPool = require('./domain-pool');
  assert.equal(domainPool.reservedApex('hzx168.cc'), false);
  assert.equal(domainPool.reservedApex('www.hzx168.cc'), false);
  assert.equal(domainPool.reservedApex('hzx188.cc'), true);

  const names = [];
  const admitted = await logic.admitDomain({
    apex: 'hzx168.cc',
    zoneId: 'zone',
    ip: IP,
    attempts: 1,
    cf: {
      async upsertAddressRecord({ name, content }) {
        names.push({ name, content });
        return { id: 'rec-hzx', created: true, changed: true, prev: null };
      },
      async applyCleanup() {
        return { action: 'leave' };
      },
    },
    checkHost: async () => ({ state: 'safe', copy: '' }),
  });
  assert.equal(admitted.usable, true);
  assert.equal(names.length, 1);
  assert.match(names[0].name, /^[a-z0-9]{3}\.[a-z0-9]{3}\.hzx168\.cc$/);
  assert.notEqual(names[0].name, 'hzx168.cc');
  assert.equal(names[0].content, IP);
});

test('zone list follows Cloudflare pages and does not echo the token', async () => {
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push({ url: String(url), auth: options.headers.Authorization });
    const page = new URL(url).searchParams.get('page');
    if (page === '1') {
      return jsonResponse(200, {
        success: true,
        result: [
          { id: 'a'.repeat(32), name: 'Example.COM', status: 'active' },
          { id: 'b'.repeat(32), name: 'gone.test', status: 'deleted' },
        ],
        result_info: { total_pages: 2 },
      });
    }
    return jsonResponse(200, {
      success: true,
      result: [{ id: 'c'.repeat(32), name: 'second.test', status: 'pending' }],
      result_info: { total_pages: 2 },
    });
  };
  const zones = await cloudflare.listZones({ token: TOKEN, fetchImpl });
  assert.deepEqual(zones.map((zone) => zone.name), ['example.com', 'second.test']);
  assert.equal(seen.length, 2);
  assert.ok(seen.every((item) => item.auth === 'Bearer ' + TOKEN));
  assert.ok(seen.every((item) => !item.url.includes(TOKEN)));

  await assert.rejects(
    () => cloudflare.listZones({
      token: TOKEN,
      fetchImpl: async () => jsonResponse(403, { success: false, errors: [{ message: 'denied ' + TOKEN }] }),
    }),
    (err) => {
      assert.match(err.message, /denied/);
      assert.equal(err.message.includes(TOKEN), false);
      return true;
    },
  );
});

test('DNS upsert is DNS-only and turns an existing proxied record off', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url: String(url), method: options.method || 'GET', body });
    if ((options.method || 'GET') === 'GET') {
      return jsonResponse(200, {
        success: true,
        result: [{ id: 'rec1', type: 'A', name: 'hu3.x5b.example.com', content: '1.2.3.4', proxied: true, ttl: 1 }],
      });
    }
    return jsonResponse(200, { success: true, result: { id: 'rec1' } });
  };
  const updated = await cloudflare.upsertAddressRecord({
    token: TOKEN,
    zoneId: 'z'.repeat(32),
    name: 'hu3.x5b.example.com',
    content: IP,
    fetchImpl,
  });
  assert.equal(updated.created, false);
  assert.equal(updated.changed, true);
  assert.equal(updated.prev.proxied, true);
  const patch = calls.find((item) => item.method === 'PATCH');
  assert.ok(patch);
  assert.equal(patch.body.proxied, false);
  assert.equal(patch.body.type, 'A');
  assert.equal(patch.body.content, IP);
  assert.equal(calls.some((item) => item.method === 'POST'), false);

  const createdCalls = [];
  const created = await cloudflare.upsertAddressRecord({
    token: TOKEN,
    zoneId: 'z'.repeat(32),
    name: 'ab1.cd2.example.com',
    content: IP,
    fetchImpl: async (url, options) => {
      createdCalls.push({ method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
      if ((options.method || 'GET') === 'GET') return jsonResponse(200, { success: true, result: [] });
      return jsonResponse(200, { success: true, result: { id: 'rec-new' } });
    },
  });
  assert.equal(created.created, true);
  assert.equal(created.id, 'rec-new');
  const post = createdCalls.find((item) => item.method === 'POST');
  assert.equal(post.body.proxied, false);
  assert.equal(post.body.content, IP);
  assert.equal(post.body.name, 'ab1.cd2.example.com');
});

test('cleanup deletes records this system created and restores ones it only edited', () => {
  assert.equal(logic.cleanupPlan({ createdByUs: true, changed: true, hasPrev: false }), 'delete');
  assert.equal(logic.cleanupPlan({ createdByUs: false, changed: true, hasPrev: true }), 'restore');
  assert.equal(logic.cleanupPlan({ createdByUs: false, changed: false, hasPrev: true }), 'leave');
});

test('checkHost sends the third-level host to the existing WeChat detector', async () => {
  process.env.WECHAT_COPY_DETECT_URL = 'https://detect.example/check';
  const calls = [];
  const previous = global.fetch;
  global.fetch = async (url) => {
    calls.push(String(url));
    return {
      status: 200,
      headers: { get: () => '' },
      text: async () => JSON.stringify({ code: 0, status: '正常', action: 'normal' }),
    };
  };
  try {
    const wechat = require('./wechat-block');
    const result = await wechat.checkHost('https://hu3.x5b.example.com/');
    assert.equal(result.state, 'safe');
    assert.equal(result.checkedUrl, 'https://hu3.x5b.example.com/');
    assert.ok(calls.some((url) => url.includes('url=' + encodeURIComponent('hu3.x5b.example.com'))));
    assert.equal(calls.some((url) => /[?&]url=example\.com(?:&|$)/.test(url)), false);
  } finally {
    global.fetch = previous;
  }
});

test('third-level labels are two random groups of exactly 3 letters or digits', () => {
  for (let i = 0; i < 30; i += 1) {
    const built = logic.buildCheckHost('example.com');
    assert.match(built.probe, /^[a-z0-9]{3}$/);
    assert.match(built.middle, /^[a-z0-9]{3}$/);
    assert.equal(built.host, built.probe + '.' + built.middle + '.example.com');
    assert.equal(built.url, 'https://' + built.host + '/');
    assert.equal(logic.validCheckHost(built.host, 'example.com'), true);
  }
  assert.equal(logic.validCheckHost('hu3.x5b.example.com', 'example.com'), true);
  assert.equal(logic.validCheckHost('hu.x5b.example.com', 'example.com'), false);
  assert.equal(logic.validCheckHost('example.com', 'example.com'), false);
});

test('only a 正常 result is stored as usable', async () => {
  const states = ['continue', 'blocked', 'unknown', 'safe'];
  let cursor = 0;
  const checks = [];
  const cleanups = [];
  const cf = {
    async upsertAddressRecord({ name, content }) {
      return { id: 'id-' + name, created: true, changed: true, prev: null, content };
    },
    async applyCleanup(args) {
      cleanups.push(args);
      return { action: args.plan };
    },
  };
  const admitted = await logic.admitDomain({
    apex: 'example.com',
    zoneId: 'zone',
    ip: IP,
    cf,
    attempts: 4,
    checkHost: async (host) => {
      const state = states[cursor];
      cursor += 1;
      checks.push(host);
      return { state, copy: state === 'continue' ? '继续访问' : '' };
    },
  });
  assert.equal(admitted.usable, true);
  assert.equal(admitted.status, 'active');
  assert.equal(admitted.wechatState, 'safe');
  assert.equal(admitted.wechatStatus, '正常');
  assert.equal(admitted.checkHost, checks[3]);
  assert.match(admitted.checkHost, /^[a-z0-9]{3}\.[a-z0-9]{3}\.example\.com$/);
  assert.equal(cleanups.length, 3);
  assert.ok(cleanups.every((item) => item.plan === 'delete'));
  assert.ok(cleanups.every((item) => item.recordId !== 'id-' + admitted.checkHost));

  for (const state of ['continue', 'blocked', 'unknown']) {
    const cleaned = [];
    const rejected = await logic.admitDomain({
      apex: 'example.com',
      zoneId: 'zone',
      ip: IP,
      cf: {
        async upsertAddressRecord({ name }) {
          return { id: 'bad-' + name, created: true, changed: true, prev: null };
        },
        async applyCleanup(args) {
          cleaned.push(args);
          return { action: args.plan };
        },
      },
      attempts: 1,
      checkHost: async () => ({ state, copy: '' }),
    });
    assert.equal(rejected.usable, false, state);
    assert.equal(rejected.status, 'rejected', state);
    assert.notEqual(rejected.wechatState, 'safe');
    assert.equal(rejected.dnsRecordId, '');
    assert.equal(cleaned.length, 1);
    assert.equal(cleaned[0].plan, 'delete');
    if (state === 'continue') assert.equal(rejected.rejectReason, '继续访问');
    if (state === 'blocked') assert.equal(rejected.rejectReason, '停止访问');
    if (state === 'unknown') assert.equal(rejected.rejectReason, '检测失败');
  }

  const forced = logic.finalizeAdmission({
    keep: true,
    wechatState: 'continue',
    dnsOk: true,
    checkHost: 'hu3.x5b.example.com',
    dnsRecordId: 'should-drop',
    dnsCreated: true,
  });
  assert.equal(forced.usable, false);
  assert.equal(forced.dnsRecordId, '');
  assert.equal(forced.status, 'rejected');
});

test('a pre-existing proxied record is restored instead of deleted when the check fails', async () => {
  const cleanups = [];
  const rejected = await logic.admitDomain({
    apex: 'example.com',
    zoneId: 'zone',
    ip: IP,
    attempts: 1,
    cf: {
      async upsertAddressRecord() {
        return {
          id: 'old-rec',
          created: false,
          changed: true,
          prev: { content: '9.9.9.9', proxied: true, ttl: 1 },
        };
      },
      async applyCleanup(args) {
        cleanups.push(args);
        return { action: args.plan };
      },
    },
    checkHost: async () => ({ state: 'blocked', copy: '停止访问' }),
  });
  assert.equal(rejected.usable, false);
  assert.equal(cleanups.length, 1);
  assert.equal(cleanups[0].plan, 'restore');
  assert.equal(cleanups[0].recordId, 'old-rec');
  assert.equal(cleanups[0].prev.proxied, true);
  assert.equal(cleanups[0].prev.content, '9.9.9.9');
});
