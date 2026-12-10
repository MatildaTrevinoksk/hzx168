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

function scriptedChecker(states) {
  const calls = [];
  let cursor = 0;
  return {
    calls,
    async check(host) {
      calls.push(host);
      const state = states[Math.min(cursor, states.length - 1)];
      cursor += 1;
      return { state, copy: '' };
    },
  };
}

function memoryCf() {
  const names = [];
  const cleanups = [];
  return {
    names,
    cleanups,
    async upsertAddressRecord({ name, content }) {
      names.push({ name, content });
      return { id: 'id-' + name, created: true, changed: true, prev: null, content };
    },
    async applyCleanup(args) {
      cleanups.push(args);
      return { action: args.plan };
    },
  };
}

test('入库 keeps the domain when only the second level is 正常', async () => {
  const cf = memoryCf();
  const checker = scriptedChecker(['blocked', 'safe']);
  const admitted = await logic.admitDomain({
    apex: 'example.com',
    zoneId: 'zone',
    ip: IP,
    cf,
    checkHost: checker.check,
  });
  assert.equal(admitted.usable, true);
  assert.equal(admitted.status, 'active');
  assert.equal(admitted.admittedLevel, 'second');
  assert.equal(admitted.wechatState, 'safe');
  assert.equal(admitted.wechatStatus, '正常');
  assert.equal(checker.calls.length, 2);
  assert.match(checker.calls[0], /^[a-z0-9]{3}\.[a-z0-9]{3}\.example\.com$/);
  assert.equal(checker.calls[1], checker.calls[0].split('.').slice(1).join('.'));
  assert.equal(admitted.checkHost, checker.calls[1]);
  assert.equal(cf.names.some((item) => item.name === 'example.com'), false);
  assert.equal(cf.cleanups.length, 1);
  assert.equal(cf.cleanups[0].recordId, 'id-' + checker.calls[0]);
});

test('入库 keeps the domain when only the root is 正常', async () => {
  const cf = memoryCf();
  const checker = scriptedChecker(['continue', 'blocked', 'safe']);
  const admitted = await logic.admitDomain({
    apex: 'example.com',
    zoneId: 'zone',
    ip: IP,
    cf,
    checkHost: checker.check,
  });
  assert.equal(admitted.usable, true);
  assert.equal(admitted.admittedLevel, 'root');
  assert.equal(admitted.wechatState, 'safe');
  assert.equal(admitted.checkHost, '');
  assert.equal(admitted.dnsRecordId, '');
  assert.deepEqual(checker.calls.map((host) => host.split('.').length), [4, 3, 2]);
  assert.equal(checker.calls[2], 'example.com');
  assert.equal(checker.calls[1], checker.calls[0].split('.').slice(1).join('.'));
  assert.equal(cf.names.some((item) => item.name === 'example.com'), false);
  assert.equal(cf.cleanups.length, 2);
});

test('入库 rejects a domain when third, second, and root are blocked or 继续访问', async () => {
  for (const states of [
    ['blocked', 'blocked', 'blocked'],
    ['continue', 'continue', 'continue'],
    ['blocked', 'continue', 'blocked'],
    ['continue', 'blocked', 'continue'],
  ]) {
    const cf = memoryCf();
    const checker = scriptedChecker(states);
    const rejected = await logic.admitDomain({
      apex: 'example.com',
      zoneId: 'zone',
      ip: IP,
      cf,
      checkHost: checker.check,
    });
    assert.equal(rejected.usable, false, states.join(','));
    assert.equal(rejected.status, 'rejected', states.join(','));
    assert.notEqual(rejected.wechatState, 'safe');
    assert.equal(rejected.dnsRecordId, '');
    assert.equal(checker.calls.length, 3);
    assert.equal(checker.calls[2], 'example.com');
    assert.equal(cf.names.some((item) => item.name === 'example.com'), false);
    assert.equal(cf.cleanups.length, 2);
  }
});

test('检测失败 is not treated as 正常 during 入库', async () => {
  const failed = await logic.admitDomain({
    apex: 'example.com',
    zoneId: 'zone',
    ip: IP,
    cf: memoryCf(),
    checkHost: async () => ({ state: 'unknown', copy: '' }),
  });
  assert.equal(failed.usable, false);
  assert.equal(failed.wechatState, 'unknown');
  assert.equal(failed.wechatStatus, '检测失败');
  assert.equal(failed.rejectReason, '检测失败');

  const cf = memoryCf();
  const checker = scriptedChecker(['unknown', 'safe']);
  const admitted = await logic.admitDomain({
    apex: 'example.com',
    zoneId: 'zone',
    ip: IP,
    cf,
    checkHost: checker.check,
  });
  assert.equal(admitted.usable, true);
  assert.equal(admitted.admittedLevel, 'second');
  assert.equal(checker.calls.length, 2);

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
  assert.equal(cleanups.length, 2);
  assert.equal(cleanups[0].plan, 'restore');
  assert.equal(cleanups[0].recordId, 'old-rec');
  assert.equal(cleanups[0].prev.proxied, true);
  assert.equal(cleanups[0].prev.content, '9.9.9.9');
  assert.equal(cleanups[1].plan, 'restore');
});

test('site hostnames use a random prefix only and no path suffix', () => {
  const site = logic.buildSiteHost('xxx.com', () => 0);
  assert.equal(site.host, 'aaa.aaa.xxx.com');
  assert.equal(site.url, 'https://aaa.aaa.xxx.com');
  assert.equal(site.url.slice('https://'.length), site.host);
  assert.equal(site.level, 'third');
  assert.equal(logic.secondLevelOf(site.host, 'xxx.com'), 'aaa.xxx.com');
  assert.equal(logic.secondLevelOf('hu1.h16.xxx.com', 'xxx.com'), 'h16.xxx.com');
});

function poolDomain(id, apex) {
  return {
    id,
    apex,
    usable: true,
    status: 'active',
    wechatState: 'safe',
    httpsReady: true,
    certMiddle: 'wmo',
    admittedLevel: 'third',
  };
}

test('round-robin assigns normal domains and repeats the only remaining one', () => {
  const domains = [poolDomain(1, 'a.com'), poolDomain(2, 'b.com'), poolDomain(3, 'c.com')];
  const agents = [{ id: 1, teamId: 9 }, { id: 2, teamId: 9 }];
  const first = logic.selectAssignments({ agents, sites: [], domains, cursor: 0 });
  assert.deepEqual(first.assignments.map((item) => item.domain.id), [1, 2]);
  const next = logic.selectAssignments({
    agents: [{ id: 3, teamId: 9 }],
    sites: [],
    domains,
    cursor: first.cursor,
  });
  assert.equal(next.assignments[0].domain.id, 3);

  const only = logic.selectAssignments({
    agents,
    sites: [],
    domains: [poolDomain(7, 'only.com')],
    cursor: 0,
  });
  assert.equal(only.assignments.length, 2);
  assert.equal(only.assignments[0].domain.id, 7);
  assert.equal(only.assignments[1].domain.id, 7);
  assert.equal(only.assignments[0].domain.apex, only.assignments[1].domain.apex);
});

test('preheat gives every 客服 one https unblocked site and reuses a single domain', async () => {
  const agents = [
    { id: 1, teamId: 10 },
    { id: 2, teamId: 10 },
    { id: 3, teamId: 10 },
  ];
  const domains = [poolDomain(7, 'only.com')];
  let n = 0;
  const result = await logic.ensureAgentSites({
    agents,
    sites: [{
      agentId: 1,
      host: 'aaa.bbb.only.com',
      url: 'https://aaa.bbb.only.com',
      wechatState: 'safe',
      status: 'active',
      httpsOk: true,
    }, {
      agentId: 2,
      host: 'ccc.ddd.only.com',
      url: 'http://ccc.ddd.only.com',
      wechatState: 'safe',
      status: 'active',
    }],
    domains,
    cursor: 0,
    buildSite: async (item) => {
      n += 1;
      const host = 'k' + n + 'k.m' + n + 'm.' + item.domain.apex;
      return {
        agentId: item.agentId,
        host,
        url: 'https://' + host,
        wechatState: 'safe',
        status: 'active',
        httpsOk: true,
      };
    },
  });
  assert.equal(result.complete, true);
  assert.equal(result.created.length, 2);
  assert.deepEqual(result.created.map((site) => site.agentId).sort(), [2, 3]);
  assert.ok(result.created.every((site) => logic.isUsableSite(site)));
  assert.ok(result.created.every((site) => site.host.endsWith('.only.com')));
  assert.ok(result.created.every((site) => site.url === 'https://' + site.host));
  assert.notEqual(result.created[0].host, result.created[1].host);
  assert.equal(n, 2);
});

function blockedSite() {
  return {
    id: 5,
    host: 'hu1.h16.xxx.com',
    apex: 'xxx.com',
    poolId: 9,
    wechatState: 'safe',
    status: 'active',
  };
}

test('third blocked and second blocked keeps the domain when the root is 正常', async () => {
  const calls = [];
  const actions = await logic.planSiteReviews({
    sites: [blockedSite()],
    checkHost: async (host) => {
      calls.push(host);
      if (host === 'hu1.h16.xxx.com' || host === 'h16.xxx.com') return { state: 'blocked' };
      return { state: 'safe' };
    },
  });
  assert.deepEqual(calls, ['hu1.h16.xxx.com', 'h16.xxx.com', 'xxx.com']);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].type, 'use-root');
  assert.equal(actions[0].poolId, 9);
  assert.equal(actions[0].secondHost, 'h16.xxx.com');
  assert.equal(actions[0].checkedRoot, true);
  assert.equal(actions[0].useRoot, true);
  assert.equal(actions[0].rootState, 'safe');
  const built = logic.buildSiteHost('xxx.com', undefined, { level: 'root' });
  assert.equal(built.host, 'xxx.com');
  assert.equal(built.url, 'https://xxx.com');
  assert.equal(built.url.slice('https://'.length), built.host);
});

test('third blocked and second blocked discards the domain when the root is not 正常', async () => {
  for (const rootState of ['blocked', 'continue', 'unknown']) {
    const calls = [];
    const actions = await logic.planSiteReviews({
      sites: [blockedSite()],
      checkHost: async (host) => {
        calls.push(host);
        if (host === 'xxx.com') return { state: rootState };
        return { state: 'blocked' };
      },
    });
    assert.deepEqual(calls, ['hu1.h16.xxx.com', 'h16.xxx.com', 'xxx.com'], rootState);
    assert.equal(actions[0].type, 'discard-domain', rootState);
    assert.equal(actions[0].checkedRoot, true, rootState);
    assert.equal(actions[0].useRoot, false, rootState);
    assert.equal(actions[0].rootState, rootState);
  }

  const kept = await logic.planSiteReviews({
    sites: [{
      id: 6,
      host: 'hu1.h16.xxx.com',
      apex: 'xxx.com',
      poolId: 9,
      wechatState: 'safe',
      status: 'active',
    }],
    checkHost: async (host) => {
      if (host === 'hu1.h16.xxx.com') return { state: 'blocked' };
      return { state: 'safe' };
    },
  });
  assert.equal(kept[0].type, 'block-site');
  assert.equal(kept[0].secondHost, 'h16.xxx.com');
  assert.equal(kept[0].secondState, 'safe');

  const continued = await logic.reviewThirdLevelBlock({
    host: 'hu1.h16.xxx.com',
    apex: 'xxx.com',
    nextState: 'blocked',
    checkHost: async () => ({ state: 'continue' }),
  });
  assert.equal(continued.discard, false);
  assert.equal(continued.checkedRoot, false);
  assert.equal(continued.secondHost, 'h16.xxx.com');
});

test('preheat does not build a site or apply for a certificate before HTTPS is ready', async () => {
  let built = 0;
  const result = await logic.ensureAgentSites({
    agents: [{ id: 1, teamId: 1 }],
    sites: [],
    domains: [{ ...poolDomain(1, 'example.com'), httpsReady: false }],
    cursor: 0,
    buildSite: async () => {
      built += 1;
      return null;
    },
  });
  assert.equal(built, 0);
  assert.equal(result.created.length, 0);
  assert.equal(result.complete, false);
  const plan = logic.siteBuildPlan(poolDomain(1, 'example.com'));
  assert.equal(plan.issueCert, false);
  assert.equal(plan.middle, 'wmo');
});
