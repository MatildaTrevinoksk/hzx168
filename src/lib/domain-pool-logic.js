
'use strict';

const crypto = require('crypto');

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const LABEL_RE = /^[a-z0-9]{3}$/;
const DEFAULT_VISITOR_IP = '191.124.5.95';
const RESERVED_APEX = new Set(['hzx188.cc', 'air666888.cc', 'localhost']);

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
function validMiddle(value) {
  return /^[a-z0-9]{3}$/.test(String(value || ''));
}

function protectedApex(apex) {
  const host = String(apex || '').trim().toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  return host === 'hzx168.cc' || host === 'hzx188.cc' || host === 'air666888.cc' || host === 'localhost';
}

function siteHostLevel(host, apex) {
  const value = String(host || '').trim().toLowerCase().replace(/\.$/, '');
  const root = String(apex || '').trim().toLowerCase().replace(/\.$/, '');
  if (!value || !root) return '';
  if (value === root) return 'root';
  if (!value.endsWith('.' + root)) return '';
  const prefix = value.slice(0, -(root.length + 1));
  const labels = prefix.split('.').filter(Boolean);
  if (labels.length === 1) return 'second';
  if (labels.length >= 2) return 'third';
  return '';
}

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
  if (options && options.level === 'second') {
    const label = randomLabel(randomIndex);
    const host = label + '.' + root;
    return {
      probe: '',
      middle: label,
      host,
      url: 'https://' + host,
      level: 'second',
    };
  }
  const middle = options && options.middle ? String(options.middle).trim().toLowerCase() : randomLabel(randomIndex);
  const probe = randomLabel(randomIndex);
  const host = probe + '.' + middle + '.' + root;
  return {
    probe,
    middle,
    host,
    url: 'https://' + host,
    level: 'third',
  };
}

/**
 * The second label is chosen when the apex is stored. The certificate is
 * *.that-label.apex, which already covers every later random first label.
 * A *.apex certificate does not cover two labels, so it is not used.
 */
function chooseCertMiddle({ certMiddle, siteMiddles, admissionMiddle } = {}) {
  if (validMiddle(certMiddle)) return String(certMiddle).toLowerCase();
  const counts = new Map();
  for (const middle of siteMiddles || []) {
    const value = String(middle || '').toLowerCase();
    if (!validMiddle(value)) continue;
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  let best = '';
  let seen = 0;
  for (const [middle, count] of counts) {
    if (count > seen) {
      best = middle;
      seen = count;
    }
  }
  if (best) return best;
  if (validMiddle(admissionMiddle)) return String(admissionMiddle).toLowerCase();
  return '';
}

function certificateNames(apex, middle) {
  const root = String(apex || '').trim().toLowerCase();
  const label = String(middle || '').trim().toLowerCase();
  if (!root || !validMiddle(label) || protectedApex(root)) return [];
  return ['*.' + label + '.' + root, '*.' + root, root];
}

function dnsChallengeName(identifier) {
  const value = String(identifier || '').trim().toLowerCase().replace(/^\*\./, '');
  if (!value) return '';
  return '_acme-challenge.' + value;
}

function probeHost(apex, middle) {
  const names = certificateNames(apex, middle);
  if (!names.length) return '';
  return 'chk.' + String(middle).trim().toLowerCase() + '.' + String(apex).trim().toLowerCase();
}

function hostCoveredByCert(host, apex, middle) {
  const name = String(host || '').trim().toLowerCase();
  const root = String(apex || '').trim().toLowerCase();
  const label = String(middle || '').trim().toLowerCase();
  if (!name || !certificateNames(root, label).length) return false;
  if (name === root) return true;
  const suffix = '.' + label + '.' + root;
  if (name.endsWith(suffix)) {
    const probe = name.slice(0, -suffix.length);
    return validMiddle(probe) && !probe.includes('.');
  }
  if (name.endsWith('.' + root)) {
    const sub = name.slice(0, -(root.length + 1));
    return validMiddle(sub) && !sub.includes('.');
  }
  return false;
}

function siteBuildPlan(domain) {
  const skip = { build: false, issueCert: false, level: '', middle: '', apex: '' };
  if (!usablePoolDomain(domain) || !domain.httpsReady) return skip;
  const apex = String(domain.apex || '').trim().toLowerCase();
  if (protectedApex(apex)) return skip;
  if (domain.admittedLevel === 'root') {
    return { build: true, issueCert: false, level: 'root', middle: '', apex };
  }
  if (domain.admittedLevel === 'second') {
    const middle = String(domain.certMiddle || '').trim().toLowerCase();
    return { build: true, issueCert: false, level: 'second', middle: validMiddle(middle) ? middle : '', apex };
  }
  const middle = String(domain.certMiddle || '').trim().toLowerCase();
  if (!validMiddle(middle)) return skip;
  return { build: true, issueCert: false, level: 'third', middle, apex };
}

const CERT_RENEW_MS = 21 * 24 * 60 * 60 * 1000;
const CERT_RETRY_MS = 2 * 60 * 1000;
const CERT_PREP_CONCURRENCY = 5;

function domainsNeedingCert(rows, now) {
  const at = now instanceof Date ? now.getTime() : Number(now) || Date.now();
  return (rows || []).filter((row) => {
    if (!row || protectedApex(row.apex)) return false;
    if (row.usable !== true || row.status !== 'active' || row.wechatState !== 'safe') return false;
    if (row.httpsStatus === 'pending') return false;
    if (!row.certPem) {
      if (row.httpsStatus === 'failed' && row.httpsCheckedAt && at - Number(row.httpsCheckedAt) < CERT_RETRY_MS) {
        return false;
      }
      return true;
    }
    if (row.notAfter && Number(row.notAfter) - at < CERT_RENEW_MS) return true;
    return false;
  });
}

function certCoversHost(certificate, host) {
  const name = String(host || '').trim().toLowerCase();
  if (!name) return false;
  const raw = certificate && (certificate.subjectaltname || certificate.subjectAltName) || '';
  const names = String(raw).split(',').map((part) => part.trim().replace(/^DNS:/i, '').toLowerCase()).filter(Boolean);
  return names.some((entry) => {
    if (entry === name) return true;
    if (!entry.startsWith('*.')) return false;
    const suffix = entry.slice(1);
    if (!name.endsWith(suffix) || name.length <= suffix.length) return false;
    const head = name.slice(0, name.length - suffix.length);
    return head.length > 0 && !head.includes('.');
  });
}

function http01HostAllowed(host) {
  const name = String(host || '').trim().toLowerCase().replace(/\.$/, '');
  if (!name || name.includes('*') || name.includes('/') || /\s/.test(name)) return false;
  if (name === 'hzx168.cc' || name.endsWith('.hzx168.cc')) return false;
  if (name === 'hzx188.cc' || name.endsWith('.hzx188.cc')) return false;
  if (name === 'air666888.cc' || name.endsWith('.air666888.cc')) return false;
  if (name === 'localhost' || name.endsWith('.localhost')) return false;
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(name);
}

function http01CertbotArgs(host, { webroot = '/var/www/acme', email = 'admin@hzx188.cc' } = {}) {
  const name = String(host || '').trim().toLowerCase();
  if (!http01HostAllowed(name)) return [];
  return [
    'certonly',
    '--webroot',
    '-w', webroot,
    '-d', name,
    '--non-interactive',
    '--agree-tos',
    '--keep-until-expiring',
    '-m', email,
  ];
}

function exactHostNginxConf({ host, certPath, keyPath } = {}) {
  const name = String(host || '').trim().toLowerCase();
  const cert = String(certPath || '');
  const key = String(keyPath || '');
  if (!http01HostAllowed(name) || !cert || !key || cert.includes('\n') || key.includes('\n')) return '';
  return [
    'server {',
    '    listen 443 ssl http2;',
    '    server_name ' + name + ';',
    '    ssl_certificate     ' + cert + ';',
    '    ssl_certificate_key ' + key + ';',
    '    ssl_protocols TLSv1.2 TLSv1.3;',
    '',
    '    location / {',
    '        proxy_pass http://127.0.0.1:80;',
    '        proxy_set_header Host $host;',
    '        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
    '        proxy_set_header X-Forwarded-Proto https;',
    '        proxy_http_version 1.1;',
    '        proxy_set_header Upgrade $http_upgrade;',
    '        proxy_set_header Connection "upgrade";',
    '    }',
    '}',
    '',
  ].join('\n');
}


function jumpOnlyHostNginxConf({ host, certPath, keyPath } = {}) {
  const name = String(host || '').trim().toLowerCase();
  const cert = String(certPath || '');
  const key = String(keyPath || '');
  if (!http01HostAllowed(name) || !cert || !key || cert.includes('\n') || key.includes('\n')) return '';
  return [
    'server {',
    '    listen 443 ssl http2;',
    '    server_name ' + name + ';',
    '    ssl_certificate     ' + cert + ';',
    '    ssl_certificate_key ' + key + ';',
    '    ssl_protocols TLSv1.2 TLSv1.3;',
    '',
    '    location ~ "^/api/[A-Za-z0-9_-]+/?$" {',
    '        proxy_pass http://hzx_backend_internal;',
    '        proxy_http_version 1.1;',
    '        proxy_set_header Host $host;',
    '        proxy_set_header X-Real-IP $remote_addr;',
    '        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
    '        proxy_set_header X-Forwarded-Proto https;',
    '        proxy_set_header CF-Connecting-IP $http_cf_connecting_ip;',
    '    }',
    '',
    '    location = /api {',
    '        default_type text/plain;',
    '        return 404 " ";',
    '    }',
    '',
    '    location / {',
    '        default_type text/plain;',
    '        return 404 " ";',
    '    }',
    '}',
    '',
  ].join('\n');
}


function rejectHandshakeNginxConf() {
  return [
    '# Unknown names must not receive another domain\'s certificate.',
    'server {',
    '    listen 443 ssl default_server;',
    '    server_name _;',
    '    ssl_reject_handshake on;',
    '}',
    '',
  ].join('\n');
}

async function mapWithConcurrency(items, limit, fn) {
  const list = Array.from(items || []);
  if (!list.length) return;
  const width = Math.max(1, Math.min(list.length, Number(limit) || 1));
  let cursor = 0;
  async function worker() {
    while (cursor < list.length) {
      const index = cursor;
      cursor += 1;
      await fn(list[index], index);
    }
  }
  await Promise.all(Array.from({ length: width }, () => worker()));
}

function poolNginxConf({ apex, middle, certPath, keyPath, serveRoot } = {}) {
  const names = certificateNames(apex, middle);
  if (!names.length) return '';
  const rootName = String(apex).trim().toLowerCase();
  const serverNames = ['*.' + String(middle).trim().toLowerCase() + '.' + rootName, '*.' + rootName];
  if (serveRoot) serverNames.push(rootName);
  const cert = String(certPath || '');
  const key = String(keyPath || '');
  if (!cert || !key || cert.includes('\n') || key.includes('\n')) return '';
  return [
    'server {',
    '    listen 443 ssl http2;',
    '    server_name ' + serverNames.join(' ') + ';',
    '    ssl_certificate     ' + cert + ';',
    '    ssl_certificate_key ' + key + ';',
    '    ssl_protocols TLSv1.2 TLSv1.3;',
    '',
    '    location / {',
    '        proxy_pass http://127.0.0.1:80;',
    '        proxy_set_header Host $host;',
    '        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
    '        proxy_set_header X-Forwarded-Proto https;',
    '        proxy_http_version 1.1;',
    '        proxy_set_header Upgrade $http_upgrade;',
    '        proxy_set_header Connection "upgrade";',
    '    }',
    '}',
    '',
  ].join('\n');
}

function usablePoolDomain(domain) {
  return !!(
    domain
    && domain.usable === true
    && domain.status === 'active'
    && domain.wechatState === 'safe'
    && domain.httpsReady === true
  );
}

function isUsableSite(site) {
  if (!site || site.status === 'discarded' || site.status === 'blocked') return false;
  if (site.httpsOk !== true) return false;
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
      const level = siteHostLevel(site.host, site.apex);
      if (level === 'third') {
        actions.push({
          type: 'continue-advance',
          fromLevel: 'third',
          nextLevel: 'second',
          siteId: site.id,
          poolId: site.poolId,
          host: site.host,
          apex: site.apex,
          state: 'continue',
        });
      } else if (level === 'second') {
        actions.push({
          type: 'continue-advance',
          fromLevel: 'second',
          nextLevel: 'root',
          siteId: site.id,
          poolId: site.poolId,
          host: site.host,
          apex: site.apex,
          state: 'continue',
        });
      } else if (level === 'root') {
        actions.push({
          type: 'continue-delete-root',
          fromLevel: 'root',
          siteId: site.id,
          poolId: site.poolId,
          host: site.host,
          apex: site.apex,
          state: 'continue',
        });
      } else {
        actions.push({ type: 'unusable', siteId: site.id, poolId: site.poolId, state: 'continue' });
      }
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

function poolKey(site) {
  if (site && site.poolId != null) return site.poolId;
  return site && site.apex ? site.apex : null;
}

/**
 * Each 客服 keeps one current site and one preheated standby site.
 * While unused domains remain, a slot takes a domain nobody else holds.
 * Only when every usable domain is already held does a slot share one,
 * picked at random, and a standby avoids its own 客服's current domain
 * when another domain exists.
 */
function planAgentLinks({ agents, sites, domains, random, startDomainId, excludeDomainIds } = {}) {
  const rand = typeof random === 'function' ? random : Math.random;
  const usableDomains = (domains || []).filter(usablePoolDomain);
  const excluded = new Set((excludeDomainIds || []).map((id) => Number(id)));
  const usableSites = (sites || []).filter((site) => site && site.id != null && isUsableSite(site));
  const taken = new Set();
  const roles = new Map();
  const chosen = new Map();

  const unusedLeft = () => usableDomains.some((domain) => !taken.has(domain.id));

  for (const agent of agents || []) {
    const owned = usableSites.filter((site) => site.agentId === agent.id);
    let pick = owned.find((site) => site.siteRole === 'current' && !taken.has(poolKey(site)))
      || owned.find((site) => !taken.has(poolKey(site)));
    if (!pick && !unusedLeft()) {
      pick = owned.find((site) => site.siteRole === 'current') || owned[0];
    }
    const state = { current: null, standby: null };
    if (pick) {
      state.current = pick;
      roles.set(pick.id, 'current');
      if (poolKey(pick) != null) taken.add(poolKey(pick));
    }
    chosen.set(agent.id, state);
  }

  for (const agent of agents || []) {
    const state = chosen.get(agent.id);
    const currentKey = state.current ? poolKey(state.current) : null;
    const owned = usableSites.filter((site) => site.agentId === agent.id && roles.get(site.id) !== 'current');
    let pick = owned.find((site) => site.siteRole === 'standby' && !taken.has(poolKey(site)) && poolKey(site) !== currentKey)
      || owned.find((site) => !taken.has(poolKey(site)) && poolKey(site) !== currentKey);
    if (!pick && !unusedLeft()) {
      pick = owned.find((site) => poolKey(site) !== currentKey) || owned[0];
    }
    if (pick) {
      state.standby = pick;
      roles.set(pick.id, 'standby');
      if (poolKey(pick) != null) taken.add(poolKey(pick));
    }
  }

  for (const site of usableSites) {
    if (!roles.has(site.id)) roles.set(site.id, 'extra');
  }

  function pickDomain(avoid) {
    if (!usableDomains.length) return null;
    const unused = usableDomains.filter((domain) => !taken.has(domain.id) && !excluded.has(Number(domain.id)));
    if (unused.length) {
      // Start from the persisted round-robin cursor so a domain that failed
      // last time is not retried first on every tick.
      let from = 0;
      if (startDomainId != null) {
        const at = unused.findIndex((domain) => Number(domain.id) >= Number(startDomainId));
        from = at >= 0 ? at : 0;
      }
      const pick = unused[from];
      taken.add(pick.id);
      return pick;
    }
    const preferred = usableDomains.filter((domain) => !avoid.has(domain.id));
    const choices = preferred.length ? preferred : usableDomains;
    const index = Math.min(choices.length - 1, Math.floor(rand() * choices.length));
    return choices[Math.max(0, index)];
  }

  const builds = [];
  for (const agent of agents || []) {
    const state = chosen.get(agent.id);
    if (state.current) continue;
    const domain = pickDomain(new Set());
    if (!domain) continue;
    state.current = { poolId: domain.id };
    builds.push({ agentId: agent.id, teamId: agent.teamId, domain, role: 'current' });
  }
  for (const agent of agents || []) {
    const state = chosen.get(agent.id);
    if (state.standby) continue;
    const avoid = new Set();
    if (state.current && poolKey(state.current) != null) avoid.add(poolKey(state.current));
    const domain = pickDomain(avoid);
    if (!domain) continue;
    state.standby = { poolId: domain.id };
    builds.push({ agentId: agent.id, teamId: agent.teamId, domain, role: 'standby' });
  }

  const complete = (agents || []).every((agent) => {
    const state = chosen.get(agent.id);
    return !!(state && state.current && state.standby);
  });
  return {
    roles: [...roles.entries()].map(([siteId, role]) => ({ siteId, role })),
    builds,
    complete,
  };
}

async function ensureAgentSites({ agents, sites, domains, cursor, buildSite, maxRounds, random, applyRoles, maxAttempts }) {
  const rounds = Math.max(1, Number(maxRounds) || 3);
  // Upper bound on build attempts per tick so a pool full of failing domains
  // cannot keep one maintenance tick busy for too long.
  const attemptLimitTotal = Math.max(rounds, Number(maxAttempts) || 12);
  let currentSites = (sites || []).slice();
  let currentDomains = (domains || []).slice();
  const created = [];
  const failedDomainIds = new Set();
  const attemptedDomainIds = [];
  let attempts = 0;
  let nextCursor = Number(cursor) || 0;
  let complete = false;
  for (let round = 0; round < rounds; round += 1) {
    const plan = planAgentLinks({
      agents,
      sites: currentSites,
      domains: currentDomains,
      random,
      startDomainId: nextCursor > 0 ? nextCursor : null,
      excludeDomainIds: [...failedDomainIds],
    });
    if (applyRoles) await applyRoles(plan.roles);
    for (const item of plan.roles) {
      const site = currentSites.find((row) => row.id === item.siteId);
      if (site) site.siteRole = item.role;
    }
    if (!plan.builds.length) {
      complete = plan.complete;
      break;
    }
    let progressed = false;
    let budgetHit = false;
    for (const item of plan.builds) {
      if (attempts >= attemptLimitTotal) {
        budgetHit = true;
        break;
      }
      attempts += 1;
      const domainId = item.domain && item.domain.id != null ? Number(item.domain.id) : null;
      if (domainId != null) attemptedDomainIds.push(domainId);
      let built = null;
      try {
        built = await buildSite(item);
      } catch (_) {
        built = null;
      }
      if (built && built.discardedDomainId != null) {
        currentDomains = currentDomains.filter((domain) => domain.id !== built.discardedDomainId);
        progressed = true;
      }
      if (built && isUsableSite(built)) {
        currentSites.push({
          ...built,
          agentId: built.agentId || item.agentId,
          poolId: built.poolId != null ? built.poolId : item.domain.id,
          siteRole: item.role,
        });
        created.push({ ...built, agentId: built.agentId || item.agentId, role: item.role });
        progressed = true;
      } else if (domainId != null && !(built && built.discardedDomainId != null)) {
        // Build failed (WeChat continue/blocked, DNS or HTTPS failure):
        // skip this domain for the rest of this tick.
        failedDomainIds.add(domainId);
      }
    }
    // plan.complete also counts domains merely planned for building, so judge
    // completeness by whether any slot still needs a build.
    const after = planAgentLinks({ agents, sites: currentSites, domains: currentDomains, random });
    complete = after.complete && after.builds.length === 0;
    if (complete || budgetHit) break;
    if (!progressed) {
      // Nothing was built. Keep going only if another domain is still untried
      // and there is still a slot to fill.
      const remaining = planAgentLinks({
        agents,
        sites: currentSites,
        domains: currentDomains,
        random,
        excludeDomainIds: [...failedDomainIds],
      });
      if (!remaining.builds.length) break;
    }
  }
  {
    const finalPlan = planAgentLinks({ agents, sites: currentSites, domains: currentDomains, random });
    complete = finalPlan.complete && finalPlan.builds.length === 0;
  }
  if (attemptedDomainIds.length) {
    // Continue after the last attempted domain next tick; wrap to the start.
    const last = attemptedDomainIds[attemptedDomainIds.length - 1];
    const ids = (domains || []).filter(usablePoolDomain).map((domain) => Number(domain.id)).sort((a, b) => a - b);
    const following = ids.find((id) => id > last);
    nextCursor = following != null ? following : 0;
  }
  return {
    cursor: nextCursor,
    created,
    complete,
    failedDomainIds: [...failedDomainIds],
    attempts,
  };
}

module.exports = {
  ALPHABET,
  DEFAULT_VISITOR_IP,
  RESERVED_APEX,
  randomLabel,
  buildCheckHost,
  siteHostLevel,
  buildSiteHost,
  validMiddle,
  protectedApex,
  chooseCertMiddle,
  certificateNames,
  dnsChallengeName,
  probeHost,
  hostCoveredByCert,
  siteBuildPlan,
  domainsNeedingCert,
  CERT_PREP_CONCURRENCY,
  certCoversHost,
  http01HostAllowed,
  http01CertbotArgs,
  exactHostNginxConf,
  jumpOnlyHostNginxConf,
  rejectHandshakeNginxConf,
  mapWithConcurrency,
  poolNginxConf,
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
  planAgentLinks,
  ensureAgentSites,
};

