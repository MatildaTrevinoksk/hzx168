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
 * Only a safe WeChat result plus working DNS can be stored as usable.
 * continue / blocked / unknown stay in the list so the admin can see why,
 * but usable is forced false.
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

async function runAttempt({ built, ip, zoneId, cf, checkHost, createdByUs }) {
  let dns;
  try {
    dns = await cf.upsertAddressRecord({ zoneId, name: built.host, content: ip });
  } catch (err) {
    return {
      ...built,
      dnsOk: false,
      dnsError: (err && err.message) || '解析失败',
      state: '',
      result: null,
      dns: null,
    };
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

/**
 * Try the previously recorded host first. If it is not 正常, generate new
 * 3+3 labels until one is safe or the attempt budget is used up.
 * DNS for a failed attempt is removed when this system created it.
 */
async function admitDomain({ apex, zoneId, ip, cf, checkHost, attempts, randomIndex, pinned }) {
  const tries = [];
  const limit = attemptLimit(attempts);
  if (pinned && pinned.host) {
    const attempt = await runAttempt({
      built: {
        probe: pinned.probe || '',
        middle: pinned.middle || '',
        host: pinned.host,
        url: 'https://' + pinned.host + '/',
      },
      ip,
      zoneId,
      cf,
      checkHost,
      createdByUs: !!pinned.createdByUs,
    });
    tries.push(attempt);
    if (attempt.dnsOk && attempt.state === 'safe') return finish(tries, attempt);
    await cleanupAttempt(cf, zoneId, attempt);
  }
  for (let i = tries.length; i < limit; i += 1) {
    const attempt = await runAttempt({
      built: buildCheckHost(apex, randomIndex),
      ip,
      zoneId,
      cf,
      checkHost,
      createdByUs: false,
    });
    tries.push(attempt);
    if (attempt.dnsOk && attempt.state === 'safe') return finish(tries, attempt);
    await cleanupAttempt(cf, zoneId, attempt);
  }
  return finish(tries, null);
}

module.exports = {
  ALPHABET,
  DEFAULT_VISITOR_IP,
  RESERVED_APEX,
  randomLabel,
  buildCheckHost,
  validCheckHost,
  validApex,
  wechatStatusText,
  finalizeAdmission,
  cleanupPlan,
  attemptLimit,
  admitDomain,
};
