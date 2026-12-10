'use strict';

const crypto = require('crypto');

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const LABEL_RE = /^[a-z0-9]{3}$/;
const DEFAULT_VISITOR_IP = '191.124.5.95';
const RESERVED_APEX = new Set(['hzx188.cc', 'localhost']);

function randomLabel(randomIndex) {
  const pick = typeof randomIndex === 'function' ? randomIndex : (n) => crypto.randomInt(n);
  let out = '';
  for (let i = 0; i < 3; i += 1) out += ALPHABET[pick(ALPHABET.length)];
  return out;
}

function buildCheckHost(apex, randomIndex) {
  const probe = randomLabel(randomIndex);
  const middle = randomLabel(randomIndex);
  const host = probe + '.' + middle + '.' + apex;
  return { probe, middle, host, url: 'https://' + host + '/' };
}

function validCheckHost(host, apex) {
  const value = String(host || '').trim().toLowerCase();
  const root = String(apex || '').trim().toLowerCase();
  if (!value || !root || !value.endsWith('.' + root)) return false;
  const prefix = value.slice(0, -(root.length + 1));
  const labels = prefix.split('.');
  return labels.length === 2 && LABEL_RE.test(labels[0]) && LABEL_RE.test(labels[1]);
}

function validApex(domain) {
  const value = String(domain || '').trim().toLowerCase().replace(/\.$/, '');
  const bare = value.replace(/^www\./, '');
  if (!value || value.length > 253 || RESERVED_APEX.has(value) || RESERVED_APEX.has(bare)) return '';
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(value)) {
    return '';
  }
  return value;
}

function wechatStatusText(state) {
  if (state === 'safe') return '正常';
  if (state === 'continue') return '继续访问';
  if (state === 'blocked') return '停止访问';
  return '检测失败';
}

function rejectReason(state, dnsOk, dnsError) {
  if (!dnsOk) return dnsError || '解析失败';
  if (state === 'continue') return '继续访问';
  if (state === 'blocked') return '停止访问';
  if (state === 'safe') return '';
  return '检测失败';
}

/**
 * Only a 正常 (safe) WeChat result can be stored as usable.
 * 继续访问, 停止访问 (拦截), and 检测失败 do not qualify.
 * DNS must succeed for a third- or second-level probe. The root is checked
 * without changing its existing A record.
 */
function finalizeAdmission(input) {
  const state = (input && input.wechatState) || 'unknown';
  const dnsOk = !!(input && input.dnsOk);
  const usable = !!(input && input.keep) && state === 'safe' && dnsOk;
  let status = 'rejected';
  if (usable) status = 'active';
  else if (!dnsOk) status = 'dns_failed';
  return {
    usable,
    status,
    wechatState: state,
    wechatStatus: wechatStatusText(state),
    rejectReason: usable ? '' : rejectReason(state, dnsOk, input && input.dnsError),
    checkHost: (input && input.checkHost) || '',
    probe: (input && input.probe) || '',
    middle: (input && input.middle) || '',
    dnsOk,
    dnsRecordId: usable ? ((input && input.dnsRecordId) || '') : '',
    dnsCreated: usable ? !!(input && input.dnsCreated) : false,
    dnsPrev: usable ? ((input && input.dnsPrev) || null) : null,
    attemptCount: (input && input.attemptCount) || 0,
    detail: (input && input.detail) || '',
    copy: (input && input.copy) || '',
  };
}

function cleanupPlan({ createdByUs, changed, hasPrev } = {}) {
  if (createdByUs) return 'delete';
  if (changed && hasPrev) return 'restore';
  return 'leave';
}

function attemptLimit(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return 3;
  return Math.min(5, Math.floor(n));
}

function describeTries(tries) {
  return (tries || [])
    .map((item) => {
      const label = item.dnsOk === false ? '解析失败' : wechatStatusText(item.state);
      return (item.host || '?') + '=' + label;
    })
    .join('; ')
    .slice(0, 500);
}

async function runAttempt({ built, ip, zoneId, cf, checkHost, createdByUs, skipDns }) {
  let dns = null;
  if (!skipDns) {
    try {
      dns = await cf.upsertAddressRecord({ zoneId, name: built.host, content: ip });
    } catch (err) {
      return {
        ...built,
        dnsOk: false,
        dnsSkipped: false,
        dnsError: (err && err.message) || '解析失败',
        state: '',
        result: null,
        dns: null,
      };
    }
  }
  let result;
  try {
    result = await checkHost(built.host);
  } catch (err) {
    result = { state: 'unknown', detail: (err && err.message) || '检测失败', copy: '' };
  }
  return {
    ...built,
    dnsOk: true,
    dnsSkipped: !!skipDns,
    state: (result && result.state) || 'unknown',
    result,
    dns,
    createdByUs: !!(createdByUs || (dns && dns.created)),
    changed: !!(dns && dns.changed),
    hasPrev: !!(dns && dns.prev),
  };
}

async function cleanupAttempt(cf, zoneId, attempt) {
  if (!attempt || !attempt.dns || !attempt.dns.id || typeof cf.applyCleanup !== 'function') return;
  const plan = cleanupPlan(attempt);
  await cf.applyCleanup({
    zoneId,
    plan,
    recordId: attempt.dns.id,
    prev: attempt.dns.prev,
  });
}

function finish(tries, winner) {
  const shown = winner || tries[tries.length - 1] || null;
  const kept = winner || null;
  return finalizeAdmission({
    keep: !!kept,
    wechatState: shown ? (shown.state || 'unknown') : 'unknown',
    dnsOk: !!(shown && shown.dnsOk),
    dnsError: shown && shown.dnsError,
    checkHost: shown ? shown.host : '',
    probe: shown ? shown.probe : '',
    middle: shown ? shown.middle : '',
    dnsRecordId: kept && kept.dns ? kept.dns.id : '',
    dnsCreated: !!(kept && kept.createdByUs),
    dnsPrev: kept && kept.dns ? kept.dns.prev : null,
    attemptCount: tries.length,
    detail: describeTries(tries),
    copy: (shown && shown.result && shown.result.copy) || '',
  });
}

function levelPassed(attempt) {
  return !!(attempt && attempt.state === 'safe' && attempt.dnsOk);
}

/**
 * Check a generated third-level host, then its second-level parent, then the
 * root. The first 正常 level is enough to store the apex. 拦截 (停止访问) and
 * 继续访问 skip that level. 检测失败 is not 正常. The root is not given a new
 * A record, so an existing apex site is left alone.
 */
function admissionLevels(apex, randomIndex) {
  const probe = randomLabel(randomIndex);
  const middle = randomLabel(randomIndex);
  return [
    {
      level: 'third',
      probe,
      middle,
      host: probe + '.' + middle + '.' + apex,
      skipDns: false,
    },
    {
      level: 'second',
      probe,
      middle,
      host: middle + '.' + apex,
      skipDns: false,
    },
    {
      level: 'root',
      probe: '',
      middle: '',
      host: apex,
      skipDns: true,
    },
  ];
}

async function admitDomain({ apex, zoneId, ip, cf, checkHost, randomIndex }) {
  const tries = [];
  const levels = admissionLevels(apex, randomIndex);
  for (const level of levels) {
    const attempt = await runAttempt({
      built: {
        probe: level.probe,
        middle: level.middle,
        host: level.host,
        url: 'https://' + level.host + '/',
        level: level.level,
      },
      ip,
      zoneId,
      cf,
      checkHost,
      createdByUs: false,
      skipDns: level.skipDns,
    });
    tries.push(attempt);
    if (levelPassed(attempt)) {
      const out = finish(tries, attempt);
      out.admittedLevel = level.level;
      if (level.level === 'root') {
        out.checkHost = '';
        out.probe = '';
        out.middle = '';
        out.dnsRecordId = '';
        out.dnsCreated = false;
        out.dnsPrev = null;
      }
      return out;
    }
    await cleanupAttempt(cf, zoneId, attempt);
  }
  const rejected = finish(tries, null);
  rejected.admittedLevel = '';
  return rejected;
}

/**
 * Site hostname: two random 3-character labels in front of the root.
 * No path and no extra suffix after the domain.
 * Example: https://hu1.h16.xxx.com
 */
function buildSiteHost(apex, randomIndex, options) {
  const root = String(apex || '').trim().toLowerCase();
  if (options && options.level === 'root') {
    return {
      probe: '',
      middle: '',
      host: root,
      url: 'https://' + root,
      level: 'root',
    };
  }
  const built = buildCheckHost(root, randomIndex);
  return {
    probe: built.probe,
    middle: built.middle,
    host: built.host,
    url: 'https://' + built.host,
    level: 'third',
  };
}

function usablePoolDomain(domain) {
  return !!(
    domain
    && domain.usable === true
    && domain.status === 'active'
    && domain.wechatState === 'safe'
  );
}

function isUsableSite(site) {
  if (!site || site.status === 'discarded' || site.status === 'blocked') return false;
  if (site.wechatState !== 'safe') return false;
  const host = String(site.host || '').trim().toLowerCase();
  if (!host || host.includes('/')) return false;
  return String(site.url || '') === 'https://' + host;
}

function secondLevelOf(host, apex) {
  const value = String(host || '').trim().toLowerCase();
  const root = String(apex || '').trim().toLowerCase();
  if (!value || !root || !value.endsWith('.' + root)) return '';
  const prefix = value.slice(0, -(root.length + 1));
  const labels = prefix.split('.').filter(Boolean);
  if (labels.length < 2) return '';
  return labels[labels.length - 1] + '.' + root;
}

function emptyReview() {
  return {
    checkSecond: false,
    discard: false,
    useRoot: false,
    secondHost: '',
    secondState: '',
    rootHost: '',
    rootState: '',
    checkedRoot: false,
  };
}

async function readCheckState(checkHost, host) {
  try {
    const result = await checkHost(host);
    return (result && result.state) || 'unknown';
  } catch (err) {
    return 'unknown';
  }
}

/**
 * A built third-level host that later becomes 停止访问 is checked at its
 * second-level parent. If that parent is also 停止访问, the root is checked.
 * A 正常 root is kept and later sites are built on the root itself.
 * The apex is discarded only when the third level, the second level, and the
 * root are all not 正常. 停止访问, 继续访问, and 检测失败 are not 正常.
 */
async function reviewThirdLevelBlock({ host, apex, nextState, checkHost }) {
  if (nextState !== 'blocked') return emptyReview();
  const secondHost = secondLevelOf(host, apex);
  if (!secondHost) return emptyReview();
  const secondState = await readCheckState(checkHost, secondHost);
  if (secondState !== 'blocked') {
    return {
      ...emptyReview(),
      checkSecond: true,
      secondHost,
      secondState,
    };
  }
  const rootHost = String(apex || '').trim().toLowerCase();
  const rootState = await readCheckState(checkHost, rootHost);
  const rootNormal = rootState === 'safe';
  return {
    checkSecond: true,
    discard: !rootNormal,
    useRoot: rootNormal,
    secondHost,
    secondState,
    rootHost,
    rootState,
    checkedRoot: true,
  };
}

async function planSiteReviews({ sites, checkHost }) {
  const actions = [];
  for (const site of sites || []) {
    if (!site || site.wechatState !== 'safe' || site.status !== 'active') continue;
    let current;
    try {
      current = await checkHost(site.host);
    } catch (err) {
      current = { state: 'unknown', detail: (err && err.message) || '检测失败' };
    }
    const state = (current && current.state) || 'unknown';
    if (state === 'unknown') {
      actions.push({ type: 'keep', siteId: site.id, poolId: site.poolId, state: 'safe' });
      continue;
    }
    if (state === 'safe') {
      actions.push({ type: 'keep', siteId: site.id, poolId: site.poolId, state: 'safe' });
      continue;
    }
    if (state === 'continue') {
      actions.push({ type: 'unusable', siteId: site.id, poolId: site.poolId, state: 'continue' });
      continue;
    }
    if (state !== 'blocked') continue;
    const review = await reviewThirdLevelBlock({
      host: site.host,
      apex: site.apex,
      nextState: 'blocked',
      checkHost,
    });
    let type = 'block-site';
    if (review.discard) type = 'discard-domain';
    else if (review.useRoot) type = 'use-root';
    actions.push({
      type,
      siteId: site.id,
      poolId: site.poolId,
      apex: site.apex,
      state: 'blocked',
      secondHost: review.secondHost,
      secondState: review.secondState,
      rootHost: review.rootHost,
      rootState: review.rootState,
      checkedRoot: review.checkedRoot === true,
      useRoot: review.useRoot === true,
    });
  }
  return actions;
}

function selectAssignments({ agents, sites, domains, cursor }) {
  const usable = (domains || []).filter(usablePoolDomain);
  const byAgent = new Map();
  for (const site of sites || []) {
    const id = site.agentId;
    if (!byAgent.has(id)) byAgent.set(id, []);
    byAgent.get(id).push(site);
  }
  let next = Number(cursor) || 0;
  if (next < 0) next = 0;
  const assignments = [];
  for (const agent of agents || []) {
    const owned = byAgent.get(agent.id) || [];
    if (owned.some(isUsableSite)) continue;
    if (!usable.length) {
      assignments.push({ agentId: agent.id, teamId: agent.teamId, domain: null });
      continue;
    }
    const index = next % usable.length;
    assignments.push({
      agentId: agent.id,
      teamId: agent.teamId,
      domain: usable[index],
    });
    next = (index + 1) % usable.length;
  }
  return { assignments, cursor: next };
}

function agentCovered(agentId, sites) {
  return (sites || []).some((site) => site.agentId === agentId && isUsableSite(site));
}

async function ensureAgentSites({ agents, sites, domains, cursor, buildSite, maxRounds }) {
  const rounds = Math.max(1, Number(maxRounds) || 3);
  let currentSites = (sites || []).slice();
  let currentDomains = (domains || []).slice();
  let currentCursor = Number(cursor) || 0;
  const created = [];
  for (let round = 0; round < rounds; round += 1) {
    if ((agents || []).every((agent) => agentCovered(agent.id, currentSites))) {
      return { cursor: currentCursor, created, complete: true };
    }
    const plan = selectAssignments({
      agents,
      sites: currentSites,
      domains: currentDomains,
      cursor: currentCursor,
    });
    const pending = plan.assignments.filter((item) => item.domain);
    if (!pending.length) {
      return {
        cursor: currentCursor,
        created,
        complete: (agents || []).every((agent) => agentCovered(agent.id, currentSites)),
      };
    }
    currentCursor = plan.cursor;
    let progressed = false;
    for (const item of pending) {
      const built = await buildSite(item);
      if (built && built.discardedDomainId != null) {
        currentDomains = currentDomains.filter((domain) => domain.id !== built.discardedDomainId);
        progressed = true;
      }
      if (built && isUsableSite(built)) {
        currentSites.push({ ...built, agentId: built.agentId || item.agentId });
        created.push({ ...built, agentId: built.agentId || item.agentId });
        progressed = true;
      }
    }
    if (!progressed) break;
  }
  return {
    cursor: currentCursor,
    created,
    complete: (agents || []).every((agent) => agentCovered(agent.id, currentSites)),
  };
}

module.exports = {
  ALPHABET,
  DEFAULT_VISITOR_IP,
  RESERVED_APEX,
  randomLabel,
  buildCheckHost,
  buildSiteHost,
  validCheckHost,
  validApex,
  wechatStatusText,
  finalizeAdmission,
  cleanupPlan,
  attemptLimit,
  admitDomain,
  admissionLevels,
  secondLevelOf,
  isUsableSite,
  usablePoolDomain,
  reviewThirdLevelBlock,
  planSiteReviews,
  selectAssignments,
  ensureAgentSites,
};
