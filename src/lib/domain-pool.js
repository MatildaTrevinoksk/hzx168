
'use strict';

const crypto = require('crypto');
const { pool } = require('../db/pool');
const cloudflare = require('./cloudflare');
const wechatBlock = require('./wechat-block');
const jumpIntegration = require('./jump-integration');
const logic = require('./domain-pool-logic');
const poolHttps = require('./pool-https');
const domainExpiry = require('./domain-expiry');

const SETTING_TOKEN = 'cloudflare_api_token';
const SETTING_IP = 'visitor_frontend_ip';

function validIpv4(ip) {
  const parts = String(ip || '').trim().split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const n = Number(part);
    return n >= 0 && n <= 255 && String(n) === String(Number(part));
  });
}

function cryptoKey() {
  const raw = String(process.env.JWT_SECRET || '').trim();
  if (!raw) {
    const err = new Error('服务器未配置 JWT_SECRET，无法保存 Cloudflare Token');
    err.status = 500;
    throw err;
  }
  return crypto.createHash('sha256').update('domain-pool:' + raw).digest();
}

function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', cryptoKey(), iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64');
}

function decryptSecret(payload) {
  try {
    const buf = Buffer.from(String(payload || ''), 'base64');
    if (buf.length < 29) return '';
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const enc = buf.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', cryptoKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  } catch (_) {
    return '';
  }
}

function tokenHint(token) {
  const value = String(token || '');
  if (!value) return '';
  if (value.length < 8) return '已配置';
  return value.slice(-4);
}

/** Admin settings view. The stored value stays encrypted; this is the decrypted token. */
function presentAdminToken(token) {
  const value = String(token || '');
  return {
    token: value,
    tokenConfigured: value.length > 0,
    tokenHint: tokenHint(value),
  };
}

async function getSetting(key) {
  const { rows } = await pool.query('SELECT value FROM system_settings WHERE key = $1', [key]);
  return rows[0] ? rows[0].value : '';
}

async function setSetting(key, value) {
  await pool.query(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, value]
  );
}

async function readToken() {
  const stored = await getSetting(SETTING_TOKEN);
  if (!stored) return '';
  const token = decryptSecret(stored);
  if (!token) {
    const err = new Error('Cloudflare Token 无法读取，请在后台重新保存');
    err.status = 400;
    throw err;
  }
  return token;
}

async function getVisitorIp() {
  const fromDb = String(await getSetting(SETTING_IP) || '').trim();
  if (validIpv4(fromDb)) return { ip: fromDb, source: 'setting' };
  const fromEnv = String(process.env.VISITOR_FRONTEND_IP || '').trim();
  if (validIpv4(fromEnv)) return { ip: fromEnv, source: 'env' };
  return { ip: logic.DEFAULT_VISITOR_IP, source: 'default' };
}

async function publicSettings() {
  let revealed = presentAdminToken('');
  let tokenUnreadable = false;
  try {
    revealed = presentAdminToken(await readToken());
  } catch (_) {
    revealed = { token: '', tokenConfigured: true, tokenHint: '' };
    tokenUnreadable = true;
  }
  const visitor = await getVisitorIp();
  return {
    ...revealed,
    tokenUnreadable,
    visitorIp: visitor.ip,
    visitorIpSource: visitor.source,
  };
}

async function saveSettings({ token, clearToken, visitorIp } = {}) {
  if (clearToken) {
    await pool.query('DELETE FROM system_settings WHERE key = $1', [SETTING_TOKEN]);
  } else if (typeof token === 'string' && token.trim()) {
    const value = token.trim();
    if (value.length < 10 || value.length > 2000) {
      const err = new Error('Cloudflare Token 长度不正确');
      err.status = 400;
      throw err;
    }
    await setSetting(SETTING_TOKEN, encryptSecret(value));
  }
  if (typeof visitorIp === 'string' && visitorIp.trim()) {
    const ip = visitorIp.trim();
    if (!validIpv4(ip)) {
      const err = new Error('访客前端 IP 需为 IPv4 地址');
      err.status = 400;
      throw err;
    }
    await setSetting(SETTING_IP, ip);
  }
  return publicSettings();
}

function cfFor(token) {
  return {
    upsertAddressRecord: (args) => cloudflare.upsertAddressRecord({ ...args, token }),
    applyCleanup: (args) => cloudflare.applyCleanup({ ...args, token }),
  };
}

function reservedApex(apex) {
  const host = String(apex || '').trim().toLowerCase().replace(/^www\./, '');
  return host === 'hzx188.cc' || host === 'air666888.cc' || host === 'localhost';
}

function publicRow(row, binding) {
  const bound = binding || {};
  return {
    id: row.id,
    apex: row.apex,
    zoneId: row.zone_id,
    checkHost: row.check_host || '',
    checkUrl: row.check_host ? 'https://' + row.check_host + '/' : '',
    probeLabel: row.probe_label || '',
    middleLabel: row.middle_label || '',
    status: row.status,
    usable: row.usable === true && row.wechat_state === 'safe',
    wechatState: row.wechat_state || '',
    wechatStatus: row.wechat_status || logic.wechatStatusText(row.wechat_state),
    wechatDetail: row.wechat_detail || '',
    wechatCopy: row.wechat_copy || '',
    wechatCheckedAt: row.wechat_checked_at,
    attemptCount: row.attempt_count || 0,
    dnsStatus: row.dns_status || '',
    dnsDetail: row.dns_detail || '',
    dnsTargetIp: row.dns_target_ip || '',
    rejectReason: row.reject_reason || '',
    admittedLevel: row.admitted_level || '',
    certMiddle: row.cert_middle || '',
    httpsReady: row.https_ready === true,
    httpsStatus: row.https_status || '',
    httpsError: row.https_error || '',
    boundTeamId: bound.team_id || null,
    boundAgentId: bound.agent_id || null,
    boundTeamUsername: bound.team_username || '',
    boundAgentName: bound.agent_name || '',
    useForTeam: !!(bound.team_id && !bound.agent_id),
    expiresAt: row.expires_at || null,
    expiryCheckedAt: row.expiry_checked_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function listPool() {
  const { rows } = await pool.query(
    `SELECT p.*,
            b.team_id, b.agent_id,
            u.username AS team_username,
            a.name AS agent_name
       FROM domain_pool p
       LEFT JOIN domain_pool_bindings b ON b.pool_id = p.id
       LEFT JOIN users u ON u.id = b.team_id
       LEFT JOIN agents a ON a.id = b.agent_id
      ORDER BY p.id DESC`
  );
  return rows.map((row) => publicRow(row, row));
}

async function saveAdmission({ apex, zoneId, ip, admission }) {
  const usable = admission.usable === true && admission.wechatState === 'safe';
  const status = usable ? 'active' : admission.status;
  const admittedLevel = usable ? (admission.admittedLevel || '') : '';
  const keepDns = usable && admittedLevel !== 'root';
  let dnsStatus = 'failed';
  if (usable && admittedLevel === 'root') dnsStatus = 'skipped';
  else if (usable) dnsStatus = 'ok';
  else if (admission.dnsOk) dnsStatus = 'removed';
  const params = [
    apex,
    zoneId,
    keepDns ? (admission.probe || '') : '',
    keepDns ? (admission.middle || '') : '',
    keepDns ? (admission.checkHost || '') : '',
    status,
    usable,
    admission.wechatState || '',
    admission.wechatStatus || logic.wechatStatusText(admission.wechatState),
    String(admission.detail || '').slice(0, 500),
    String(admission.copy || '').slice(0, 200),
    admission.attemptCount || 0,
    dnsStatus,
    String(admission.detail || '').slice(0, 500),
    ip,
    keepDns ? (admission.dnsRecordId || '') : '',
    keepDns ? !!admission.dnsCreated : false,
    keepDns && admission.dnsPrev ? JSON.stringify(admission.dnsPrev) : null,
    usable ? '' : (admission.rejectReason || ''),
    admittedLevel,
  ];
  const { rows } = await pool.query(
    `INSERT INTO domain_pool (
        apex, zone_id, probe_label, middle_label, check_host,
        status, usable, wechat_state, wechat_status, wechat_detail, wechat_copy, wechat_checked_at,
        attempt_count, dns_status, dns_detail, dns_target_ip, dns_record_id, dns_created, dns_prev, reject_reason,
        admitted_level
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8, $9, $10, $11, NOW(),
        $12, $13, $14, $15, $16, $17, $18::jsonb, $19,
        $20
      )
      ON CONFLICT (apex) DO UPDATE SET
        zone_id = EXCLUDED.zone_id,
        probe_label = EXCLUDED.probe_label,
        middle_label = EXCLUDED.middle_label,
        check_host = EXCLUDED.check_host,
        status = EXCLUDED.status,
        usable = EXCLUDED.usable,
        wechat_state = EXCLUDED.wechat_state,
        wechat_status = EXCLUDED.wechat_status,
        wechat_detail = EXCLUDED.wechat_detail,
        wechat_copy = EXCLUDED.wechat_copy,
        wechat_checked_at = NOW(),
        attempt_count = EXCLUDED.attempt_count,
        dns_status = EXCLUDED.dns_status,
        dns_detail = EXCLUDED.dns_detail,
        dns_target_ip = EXCLUDED.dns_target_ip,
        dns_record_id = EXCLUDED.dns_record_id,
        dns_created = EXCLUDED.dns_created,
        dns_prev = EXCLUDED.dns_prev,
        reject_reason = EXCLUDED.reject_reason,
        admitted_level = EXCLUDED.admitted_level,
        updated_at = NOW()
      RETURNING *`,
    params
  );
  const saved = rows[0];
  if (!saved) return null;
  if (!usable) {
    await pool.query('DELETE FROM domain_pool_bindings WHERE pool_id = $1', [saved.id]);
  } else if (saved.check_host) {
    await pool.query(
      'UPDATE domain_pool_bindings SET host = $1 WHERE pool_id = $2',
      [saved.check_host, saved.id]
    );
  }
  return saved;
}

async function importZone({ id, name, token, ip, checkHost } = {}) {
  const apex = logic.validApex(name);
  if (!apex || reservedApex(apex)) {
    return { ok: false, apex: String(name || ''), message: '域名不正确，或是系统保留域名' };
  }
  const zoneId = String(id || '').trim();
  if (!/^[a-f0-9]{16,32}$/i.test(zoneId)) {
    return { ok: false, apex, message: '缺少 Cloudflare Zone ID' };
  }
  const existing = await pool.query('SELECT * FROM domain_pool WHERE apex = $1', [apex]);
  const prev = existing.rows[0];
  let admission;
  try {
    admission = await logic.admitDomain({
      apex,
      zoneId,
      ip,
      cf: cfFor(token),
      checkHost: checkHost || ((host) => wechatBlock.checkHost(host)),
    });
  } catch (err) {
    return { ok: false, apex, message: cloudflare.redact((err && err.message) || '导入失败', token) };
  }
  let saved;
  try {
    saved = await saveAdmission({ apex, zoneId, ip, admission });
  } catch (err) {
    if (err && err.code === '23505' && admission.dnsRecordId) {
      await cloudflare.applyCleanup({
        token,
        zoneId,
        plan: admission.dnsCreated ? 'delete' : 'leave',
        recordId: admission.dnsRecordId,
        prev: admission.dnsPrev,
      }).catch(() => {});
    }
    return { ok: false, apex, message: '入库失败，请重试' };
  }
  if (
    prev
    && prev.dns_created
    && prev.dns_record_id
    && prev.dns_record_id !== (admission.dnsRecordId || '')
  ) {
    await cloudflare.applyCleanup({
      token,
      zoneId,
      plan: 'delete',
      recordId: prev.dns_record_id,
    }).catch(() => {});
  }
  if (saved) {
    try {
      const exp = await domainExpiry.lookupDomainExpiry(apex, { timeoutMs: 8000 });
      if (exp.ok && exp.expiresAt) {
        const upd = await pool.query(
          'UPDATE domain_pool SET expires_at = $2, expiry_checked_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING *',
          [saved.id, exp.expiresAt]
        );
        if (upd.rows[0]) saved = upd.rows[0];
      }
    } catch (_) {}
  }
  if (saved && saved.usable) scheduleCertPrep(saved.id);
  return { ok: true, apex, item: publicRow(saved) };
}

async function importZones(zones) {
  const token = await readToken();
  const visitor = await getVisitorIp();
  const list = Array.isArray(zones) ? zones : [];
  const results = [];
  for (const zone of list) {
    results.push(await importZone({
      id: zone && (zone.id || zone.zoneId),
      name: zone && (zone.name || zone.apex),
      token,
      ip: visitor.ip,
    }));
  }
  return results;
}

async function recheck(id) {
  const { rows } = await pool.query('SELECT * FROM domain_pool WHERE id = $1', [Number(id)]);
  const row = rows[0];
  if (!row) {
    const err = new Error('域名不存在');
    err.status = 404;
    throw err;
  }
  const token = await readToken();
  const visitor = await getVisitorIp();
  return importZone({ id: row.zone_id, name: row.apex, token, ip: visitor.ip });
}

async function removeOne(id, token) {
  const { rows } = await pool.query('SELECT * FROM domain_pool WHERE id = $1', [Number(id)]);
  const row = rows[0];
  if (!row) return { id: Number(id), ok: false, message: '记录不存在' };
  const plan = row.dns_created ? 'delete' : (row.dns_prev ? 'restore' : 'leave');
  if (row.dns_record_id && row.zone_id && plan !== 'leave') {
    if (!token) {
      return { id: row.id, apex: row.apex, ok: false, message: '未配置 Cloudflare API Token，无法处理本系统改过的解析' };
    }
    try {
      await cloudflare.applyCleanup({
        token,
        zoneId: row.zone_id,
        plan,
        recordId: row.dns_record_id,
        prev: row.dns_prev,
      });
    } catch (err) {
      return {
        id: row.id,
        apex: row.apex,
        ok: false,
        message: 'Cloudflare 处理解析失败：' + cloudflare.redact((err && err.message) || err, token),
      };
    }
  }
  if (token && row.zone_id) {
    const siteRows = await pool.query(
      'SELECT id, host, dns_record_id, dns_created, dns_prev FROM domain_pool_sites WHERE pool_id = $1',
      [row.id]
    );
    for (const s of siteRows.rows) {
      try {
        if (s.dns_record_id) {
          await cloudflare.deleteRecord({ token, zoneId: row.zone_id, recordId: s.dns_record_id });
        } else if (s.host) {
          await cloudflare.deleteAddressRecordsByName({ token, zoneId: row.zone_id, name: s.host });
        }
      } catch (_) {}
    }
  }
  await pool.query('DELETE FROM domain_pool WHERE id = $1', [row.id]);
  return { id: row.id, apex: row.apex, ok: true };
}

async function removeDomains(ids) {
  const token = await getSetting(SETTING_TOKEN);
  const plain = token ? decryptSecret(token) : '';
  const results = [];
  const seen = new Set();
  for (const raw of ids || []) {
    const id = Number(raw);
    if (!Number.isInteger(id) || seen.has(id)) continue;
    seen.add(id);
    try {
      results.push(await removeOne(id, plain));
    } catch (err) {
      results.push({ id, ok: false, message: cloudflare.redact((err && err.message) || '删除失败', plain) });
    }
  }
  return results;
}

async function listZones() {
  const token = await readToken();
  const zones = await cloudflare.listZones({ token });
  const { rows } = await pool.query('SELECT apex, usable, status FROM domain_pool');
  const known = new Map(rows.map((row) => [row.apex, row]));
  return zones.map((zone) => {
    const saved = known.get(zone.name);
    return {
      ...zone,
      imported: !!saved,
      usable: !!(saved && saved.usable),
      poolStatus: saved ? saved.status : '',
    };
  });
}

async function applyVisitorIp(ip) {
  const { rows } = await pool.query(
    `SELECT * FROM domain_pool
      WHERE usable = TRUE AND status = 'active' AND zone_id <> '' AND check_host <> ''
      ORDER BY id`
  );
  const sites = await pool.query(
    `SELECT s.id, s.host, s.dns_record_id, p.zone_id, p.apex
       FROM domain_pool_sites s
       JOIN domain_pool p ON p.id = s.pool_id
      WHERE s.status = 'active' AND s.host <> '' AND p.zone_id <> ''
        AND p.usable = TRUE AND p.status = 'active'
      ORDER BY s.id`
  );
  if (!rows.length && !sites.rows.length) return { updated: 0, failed: [] };
  const token = await readToken();
  let updated = 0;
  const failed = [];
  for (const row of rows) {
    try {
      const dns = await cloudflare.upsertAddressRecord({
        token,
        zoneId: row.zone_id,
        name: row.check_host,
        content: ip,
      });
      await pool.query(
        `UPDATE domain_pool
            SET dns_target_ip = $1,
                dns_record_id = $2,
                dns_created = dns_created OR $3,
                dns_prev = COALESCE(dns_prev, $4::jsonb),
                dns_status = 'ok',
                updated_at = NOW()
          WHERE id = $5`,
        [ip, dns.id || row.dns_record_id, !!dns.created, dns.prev ? JSON.stringify(dns.prev) : null, row.id]
      );
      updated += 1;
    } catch (err) {
      failed.push({ apex: row.apex, message: cloudflare.redact((err && err.message) || '更新解析失败', token) });
    }
  }
  for (const row of sites.rows) {
    try {
      const dns = await cloudflare.upsertAddressRecord({
        token,
        zoneId: row.zone_id,
        name: row.host,
        content: ip,
      });
      await pool.query(
        `UPDATE domain_pool_sites
            SET dns_record_id = $1,
                dns_created = dns_created OR $2,
                dns_prev = COALESCE(dns_prev, $3::jsonb),
                updated_at = NOW()
          WHERE id = $4`,
        [dns.id || row.dns_record_id, !!dns.created, dns.prev ? JSON.stringify(dns.prev) : null, row.id]
      );
      updated += 1;
    } catch (err) {
      failed.push({ apex: row.apex, message: cloudflare.redact((err && err.message) || '更新解析失败', token) });
    }
  }
  return { updated, failed };
}

const RR_KEY = 'domain_pool_rr_cursor';
const SITE_PREFIX_TRIES = 3;

function mapAssignable(row) {
  return {
    id: row.id,
    apex: row.apex,
    zoneId: row.zone_id,
    status: row.status,
    usable: row.usable === true,
    wechatState: row.wechat_state || '',
    admittedLevel: row.admitted_level || '',
    httpsReady: row.https_ready === true,
    certMiddle: row.cert_middle || '',
  };
}

function mapSite(row) {
  const host = String(row.host || '').trim().toLowerCase();
  return {
    id: row.id,
    poolId: row.pool_id,
    agentId: row.agent_id,
    teamId: row.team_id,
    apex: row.apex || '',
    host,
    url: host ? 'https://' + host : '',
    wechatState: row.wechat_state || '',
    status: row.status || '',
    httpsOk: row.https_ok === true,
    siteRole: row.site_role || '',
  };
}

async function ensureDefaults() {
  // Usable pool domains stay shared. A minute preheat builds each 客服 a site.
}

async function listForTeam(teamId) {
  const domains = await pool.query(
    `SELECT apex
       FROM domain_pool
      WHERE usable = TRUE AND status = 'active' AND wechat_state = 'safe'
      ORDER BY apex`,
  );
  const sites = await pool.query(
    `SELECT p.apex, s.host, s.agent_id, a.name AS agent_name,
            a.username AS agent_username, a.chat_slug
       FROM domain_pool_sites s
       JOIN domain_pool p ON p.id = s.pool_id
       JOIN agents a ON a.id = s.agent_id
      WHERE s.team_id = $1
        AND s.status = 'active'
        AND s.wechat_state = 'safe'
        AND s.https_ok = TRUE
        AND p.usable = TRUE
        AND p.status = 'active'
      ORDER BY s.id DESC`,
    [teamId]
  );
  const apexRows = domains.rows.map((row) => ({
    domain: row.apex,
    source: 'pool',
    entryHost: '',
    agentId: null,
    useForTeam: false,
    shared: true,
    auto: false,
    agentName: '全体客服轮询',
    agentUsername: '',
    chatSlug: '',
    chatUrl: '',
  }));
  const siteRows = sites.rows.map((row) => ({
    domain: row.apex,
    source: 'pool',
    entryHost: row.host,
    agentId: row.agent_id,
    useForTeam: false,
    shared: true,
    auto: true,
    agentName: row.agent_name || '',
    agentUsername: row.agent_username || '',
    chatSlug: row.chat_slug || '',
    chatUrl: 'https://' + row.host,
  }));
  return [...apexRows, ...siteRows];
}

async function listAgentLinks(teamId) {
  const agents = await pool.query(
    `SELECT id, name, username, chat_slug
       FROM agents
      WHERE team_id = $1 AND status = 'enabled'
      ORDER BY id`,
    [teamId]
  );
  const ids = agents.rows.map((row) => row.id);
  const sites = ids.length ? await pool.query(
    `SELECT s.agent_id, s.host, s.site_role, p.apex
       FROM domain_pool_sites s
       JOIN domain_pool p ON p.id = s.pool_id
      WHERE s.agent_id = ANY($1::int[])
        AND s.site_role IN ('current', 'standby')
        AND s.status = 'active'
        AND s.wechat_state = 'safe'
        AND s.https_ok = TRUE
        AND p.usable = TRUE
        AND p.status = 'active'
        AND p.wechat_state = 'safe'
      ORDER BY s.id`,
    [ids]
  ) : { rows: [] };
  const byAgent = new Map();
  for (const row of sites.rows) {
    if (!byAgent.has(row.agent_id)) byAgent.set(row.agent_id, {});
    byAgent.get(row.agent_id)[row.site_role] = row;
  }
  const out = [];
  for (const agent of agents.rows) {
    const held = byAgent.get(agent.id) || {};
    const current = held.current || null;
    const standby = held.standby || null;
    const rawChat = current ? 'https://' + current.host : '';
    const rawPreheat = standby ? 'https://' + standby.host : '';
    const chatUrl = rawChat ? await jumpIntegration.wrapAgentPoolUrl(agent.id, rawChat) : '';
    const preheatUrl = rawPreheat ? await jumpIntegration.wrapAgentPoolUrl(agent.id, rawPreheat) : '';
    out.push({
      agentId: agent.id,
      agentName: agent.name || '',
      agentUsername: agent.username || '',
      chatSlug: agent.chat_slug || '',
      domain: current ? current.apex : '',
      entryHost: current ? current.host : '',
      poolUrl: rawChat,
      chatUrl,
      preheatDomain: standby ? standby.apex : '',
      preheatHost: standby ? standby.host : '',
      preheatPoolUrl: rawPreheat,
      preheatUrl,
    });
  }
  return out;
}

async function isPoolDomain(name) {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return false;
  const { rows } = await pool.query(
    'SELECT 1 FROM domain_pool WHERE apex = $1 OR check_host = $1 LIMIT 1',
    [key]
  );
  return rows.length > 0;
}

async function assignForTeam(teamId, name) {
  const key = String(name || '').trim().toLowerCase();
  const found = await pool.query(
    `SELECT id FROM domain_pool
      WHERE usable = TRUE AND status = 'active' AND wechat_state = 'safe'
        AND (apex = $1 OR check_host = $1)`,
    [key]
  );
  if (!found.rows[0]) return { error: 404, message: '域名不在可用池中' };
  return { ok: true, shared: true, teamId: Number(teamId) || null };
}

async function releaseAgent(agentId) {
  const id = Number(agentId);
  if (!Number.isInteger(id)) return;
  await pool.query('DELETE FROM domain_pool_bindings WHERE agent_id = $1', [id]);
}

async function hostForTeam(teamId) {
  const { rows } = await pool.query(
    `SELECT b.host
       FROM domain_pool_bindings b
       JOIN domain_pool p ON p.id = b.pool_id
      WHERE b.team_id = $1 AND b.agent_id IS NULL
        AND p.usable = TRUE AND p.status = 'active' AND p.wechat_state = 'safe'`,
    [teamId]
  );
  return rows[0] ? rows[0].host : '';
}

async function hostForAgent(agentId) {
  const site = await pool.query(
    `SELECT s.host
       FROM domain_pool_sites s
       JOIN domain_pool p ON p.id = s.pool_id
      WHERE s.agent_id = $1
        AND s.status = 'active'
        AND s.wechat_state = 'safe'
        AND s.https_ok = TRUE
        AND p.usable = TRUE
        AND p.status = 'active'
        AND p.wechat_state = 'safe'
      ORDER BY CASE s.site_role WHEN 'current' THEN 0 WHEN 'standby' THEN 1 ELSE 2 END, s.id DESC
      LIMIT 1`,
    [agentId]
  );
  if (site.rows[0]) return site.rows[0].host;
  const hit = await pool.query(
    `SELECT b.host
       FROM domain_pool_bindings b
       JOIN domain_pool p ON p.id = b.pool_id
      WHERE b.agent_id = $1 AND p.usable = TRUE AND p.status = 'active' AND p.wechat_state = 'safe'`,
    [agentId]
  );
  return hit.rows[0] ? hit.rows[0].host : '';
}

async function hostsForAgents(agents) {
  const list = agents || [];
  const ids = list.map((row) => Number(row.id)).filter((id) => Number.isInteger(id));
  const map = new Map();
  if (!ids.length) return map;
  const sites = await pool.query(
    `SELECT s.agent_id, s.host
       FROM domain_pool_sites s
       JOIN domain_pool p ON p.id = s.pool_id
      WHERE s.agent_id = ANY($1::int[])
        AND s.status = 'active'
        AND s.wechat_state = 'safe'
        AND s.https_ok = TRUE
        AND p.usable = TRUE
        AND p.status = 'active'
        AND p.wechat_state = 'safe'
      ORDER BY CASE s.site_role WHEN 'current' THEN 0 WHEN 'standby' THEN 1 ELSE 2 END DESC, s.id DESC`,
    [ids]
  );
  for (const row of sites.rows) map.set(row.agent_id, row.host);
  const missing = ids.filter((id) => !map.has(id));
  if (!missing.length) return map;
  const { rows } = await pool.query(
    `SELECT b.agent_id, b.host
       FROM domain_pool_bindings b
       JOIN domain_pool p ON p.id = b.pool_id
      WHERE b.agent_id = ANY($1::int[])
        AND p.usable = TRUE AND p.status = 'active' AND p.wechat_state = 'safe'`,
    [missing]
  );
  for (const row of rows) if (!map.has(row.agent_id)) map.set(row.agent_id, row.host);
  return map;
}

async function lookupBinding(host) {
  const key = String(host || '').trim().toLowerCase();
  if (!key) return null;
  const site = await pool.query(
    `SELECT s.agent_id, s.team_id, s.host
       FROM domain_pool_sites s
       JOIN domain_pool p ON p.id = s.pool_id
      WHERE lower(s.host) = $1
        AND s.status = 'active'
        AND s.wechat_state = 'safe'
        AND s.https_ok = TRUE
        AND p.usable = TRUE
        AND p.status = 'active'
        AND p.wechat_state = 'safe'
      ORDER BY s.id DESC
      LIMIT 1`,
    [key]
  );
  if (site.rows[0]) return site.rows[0];
  const { rows } = await pool.query(
    `SELECT b.agent_id, b.team_id, b.host
       FROM domain_pool p
       JOIN domain_pool_bindings b ON b.pool_id = p.id
      WHERE p.usable = TRUE AND p.status = 'active' AND p.wechat_state = 'safe'
        AND lower(p.check_host) = $1
      LIMIT 1`,
    [key]
  );
  return rows[0] || null;
}

async function listUsableHosts() {
  const { rows } = await pool.query(
    `SELECT check_host AS host FROM domain_pool
      WHERE usable = TRUE AND status = 'active' AND wechat_state = 'safe' AND check_host <> ''
     UNION
     SELECT s.host FROM domain_pool_sites s
       JOIN domain_pool p ON p.id = s.pool_id
      WHERE s.status = 'active' AND s.wechat_state = 'safe' AND s.https_ok = TRUE AND s.host <> ''
        AND p.usable = TRUE AND p.status = 'active'`
  );
  return rows.map((row) => row.host);
}

async function listEnabledAgents() {
  const { rows } = await pool.query(
    `SELECT a.id, a.team_id
       FROM agents a
       JOIN users u ON u.id = a.team_id
      WHERE a.status = 'enabled' AND u.status = 'enabled'
      ORDER BY a.id`
  );
  return rows.map((row) => ({ id: row.id, teamId: row.team_id }));
}

async function listAssignableDomains() {
  const excluded = await jumpIntegration.listApiApexes().catch(() => []);
  const { rows } = await pool.query(
    `SELECT id, apex, zone_id, status, usable, wechat_state, admitted_level, https_ready, cert_middle
       FROM domain_pool
      WHERE usable = TRUE AND status = 'active' AND wechat_state = 'safe' AND https_ready = TRUE
      ORDER BY id`
  );
  const skip = new Set((excluded || []).map((apex) => String(apex || '').toLowerCase()));
  return rows.filter((row) => !skip.has(String(row.apex || '').toLowerCase())).map(mapAssignable);
}

async function listAgentSites(agentIds) {
  if (!agentIds.length) return [];
  const { rows } = await pool.query(
    `SELECT s.*, p.apex
       FROM domain_pool_sites s
       JOIN domain_pool p ON p.id = s.pool_id
      WHERE s.agent_id = ANY($1::int[])`,
    [agentIds]
  );
  return rows.map(mapSite);
}

async function discardPool(poolId, reason) {
  await pool.query(
    `UPDATE domain_pool
        SET usable = FALSE,
            status = 'discarded',
            reject_reason = $2,
            updated_at = NOW()
      WHERE id = $1`,
    [poolId, String(reason || '二级已拦截').slice(0, 200)]
  );
  await pool.query(
    `UPDATE domain_pool_sites
        SET status = 'discarded', updated_at = NOW()
      WHERE pool_id = $1 AND status = 'active'`,
    [poolId]
  );
}

async function createCheckedSite({ agentId, teamId, domain, token, ip }) {
  const plan = logic.siteBuildPlan(domain);
  if (!plan.build) return null;
  const atRoot = plan.level === 'root';
  const tries = atRoot ? 1 : SITE_PREFIX_TRIES;
  for (let i = 0; i < tries; i += 1) {
    const built = logic.buildSiteHost(domain.apex, undefined, {
      level: plan.level,
      middle: plan.middle,
    });
    if (!logic.hostCoveredByCert(built.host, domain.apex, domain.certMiddle || plan.middle)) return null;
    let dns;
    try {
      dns = await cloudflare.upsertAddressRecord({
        token,
        zoneId: domain.zoneId,
        name: built.host,
        content: ip,
      });
    } catch (err) {
      console.error('[domain-pool] site dns', domain.apex, err && err.message);
      continue;
    }
    let result;
    try {
      result = await wechatBlock.checkHost(built.host);
    } catch (err) {
      result = { state: 'unknown', detail: (err && err.message) || '检测失败' };
    }
    const state = (result && result.state) || 'unknown';
    const tls = state === 'safe' ? await poolHttps.probeHttps(built.host) : { ok: false };
    if (state === 'safe' && !tls.ok) {
      if (!atRoot) {
        await pool.query(
          `UPDATE domain_pool
              SET https_ready = FALSE, https_status = 'issued', https_error = $2, https_checked_at = NOW(), updated_at = NOW()
            WHERE id = $1`,
          [domain.id, String(tls.error || 'https unavailable').slice(0, 200)]
        );
      }
      return null;
    }
    if (state !== 'safe') {
      await cloudflare.applyCleanup({
        token,
        zoneId: domain.zoneId,
        plan: dns.created ? 'delete' : (dns.prev ? 'restore' : 'leave'),
        recordId: dns.id,
        prev: dns.prev,
      }).catch(() => {});
      continue;
    }
    try {
      const inserted = await pool.query(
        `INSERT INTO domain_pool_sites (
            pool_id, team_id, agent_id, host, probe_label, middle_label,
            wechat_state, wechat_status, wechat_detail, wechat_checked_at,
            status, https_ok, dns_record_id, dns_created, dns_prev
          ) VALUES (
            $1, $2, $3, $4, $5, $6,
            'safe', '正常', $7, NOW(),
            'active', TRUE, $8, $9, $10::jsonb
          )
          RETURNING *`,
        [
          domain.id,
          teamId,
          agentId,
          built.host,
          built.probe,
          built.middle,
          String((result && result.detail) || '').slice(0, 500),
          dns.id || '',
          !!dns.created,
          dns.prev ? JSON.stringify(dns.prev) : null,
        ]
      );
      return mapSite({ ...inserted.rows[0], apex: domain.apex });
    } catch (err) {
      if (err && err.code === '23505') {
        if (atRoot) {
          const existing = await pool.query(
            `SELECT * FROM domain_pool_sites WHERE host = $1 AND agent_id = $2`,
            [built.host, agentId]
          );
          if (existing.rows[0]) {
            await pool.query(
              `UPDATE domain_pool_sites
                  SET status = 'active',
                      wechat_state = 'safe',
                      wechat_status = '正常',
                      wechat_checked_at = NOW(),
                      updated_at = NOW()
                WHERE id = $1`,
              [existing.rows[0].id]
            );
            return mapSite({ ...existing.rows[0], apex: domain.apex, host: built.host, wechat_state: 'safe', status: 'active' });
          }
        }
        await cloudflare.applyCleanup({
          token,
          zoneId: domain.zoneId,
          plan: dns.created ? 'delete' : 'leave',
          recordId: dns.id,
          prev: dns.prev,
        }).catch(() => {});
        continue;
      }
      throw err;
    }
  }
  return null;
}

async function reviewActiveSites() {
  const { rows } = await pool.query(
    `SELECT s.id, s.host, s.pool_id, s.wechat_state, s.status, s.dns_record_id, p.apex, p.zone_id, p.dns_record_id AS pool_dns_record_id
       FROM domain_pool_sites s
       JOIN domain_pool p ON p.id = s.pool_id
      WHERE s.status = 'active' AND s.wechat_state = 'safe'
        AND p.usable = TRUE AND p.status = 'active'`
  );
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const sites = rows.map((row) => ({
    id: row.id,
    host: row.host,
    poolId: row.pool_id,
    apex: row.apex,
    wechatState: row.wechat_state,
    status: row.status,
  }));
  const actions = await logic.planSiteReviews({
    sites,
    checkHost: (host) => wechatBlock.checkHost(host),
  });
  for (const action of actions) {
    if (action.type === 'keep') {
      await pool.query(
        'UPDATE domain_pool_sites SET wechat_checked_at = NOW(), updated_at = NOW() WHERE id = $1',
        [action.siteId]
      );
    } else if (action.type === 'continue-advance') {
      await pool.query(
        `UPDATE domain_pool_sites
            SET wechat_state = 'continue',
                wechat_status = '继续访问',
                wechat_checked_at = NOW(),
                updated_at = NOW()
          WHERE id = $1`,
        [action.siteId]
      );
      await pool.query(
        `UPDATE domain_pool
            SET admitted_level = $2,
                usable = TRUE,
                status = 'active',
                updated_at = NOW()
          WHERE id = $1
            AND (
              ($2 = 'second' AND admitted_level IN ('third', ''))
              OR ($2 = 'root' AND admitted_level IN ('third', 'second', ''))
            )`,
        [action.poolId, action.nextLevel]
      );
    } else if (action.type === 'continue-delete-root') {
      const siteRow = rowById.get(action.siteId);
      const token = await readToken().catch(() => '');
      if (token && siteRow && siteRow.zone_id) {
        try {
          if (siteRow.dns_record_id) {
            await cloudflare.deleteRecord({ token, zoneId: siteRow.zone_id, recordId: siteRow.dns_record_id });
          }
          await cloudflare.deleteAddressRecordsByName({ token, zoneId: siteRow.zone_id, name: siteRow.host || siteRow.apex });
          if (siteRow.pool_dns_record_id) {
            await cloudflare.deleteRecord({ token, zoneId: siteRow.zone_id, recordId: siteRow.pool_dns_record_id });
          }
        } catch (err) {
          console.error('[domain-pool] root continue cf delete', siteRow.apex, err && err.message);
        }
      }
      await pool.query('DELETE FROM domain_pool_sites WHERE id = $1', [action.siteId]);
      await pool.query(
        `UPDATE domain_pool
            SET usable = FALSE,
                status = 'rejected',
                wechat_state = 'continue',
                wechat_status = '继续访问',
                reject_reason = '一级域名继续访问，已删除站点和解析',
                dns_record_id = '',
                dns_status = 'removed',
                updated_at = NOW()
          WHERE id = $1`,
        [action.poolId]
      );
    } else if (action.type === 'unusable') {
      await pool.query(
        `UPDATE domain_pool_sites
            SET wechat_state = $2,
                wechat_status = $3,
                wechat_checked_at = NOW(),
                updated_at = NOW()
          WHERE id = $1`,
        [action.siteId, action.state, logic.wechatStatusText(action.state)]
      );
    } else if (action.type === 'block-site' || action.type === 'discard-domain' || action.type === 'use-root') {
      await pool.query(
        `UPDATE domain_pool_sites
            SET status = 'blocked',
                wechat_state = 'blocked',
                wechat_status = '停止访问',
                wechat_checked_at = NOW(),
                updated_at = NOW()
          WHERE id = $1`,
        [action.siteId]
      );
      if (action.type === 'discard-domain') await discardPool(action.poolId, '三级、二级、根域名均未正常');
      if (action.type === 'use-root') {
        await pool.query(
          `UPDATE domain_pool
              SET admitted_level = 'root',
                  usable = TRUE,
                  status = 'active',
                  wechat_state = 'safe',
                  wechat_status = '正常',
                  reject_reason = '',
                  updated_at = NOW()
            WHERE id = $1`,
          [action.poolId]
        );
      }
    }
  }
  return actions;
}

async function preheatOnce() {
  const token = await readToken();
  const visitor = await getVisitorIp();
  const agents = await listEnabledAgents();
  const domains = await listAssignableDomains();
  const sites = await listAgentSites(agents.map((agent) => agent.id));
  const cursor = Number(await getSetting(RR_KEY) || 0);
  const result = await logic.ensureAgentSites({
    agents,
    sites,
    domains,
    cursor,
    maxRounds: 3,
    applyRoles: async (roles) => {
      for (const item of roles || []) {
        await pool.query(
          `UPDATE domain_pool_sites SET site_role = $2, updated_at = NOW()
            WHERE id = $1 AND site_role IS DISTINCT FROM $2`,
          [item.siteId, item.role]
        );
      }
    },
    buildSite: async (item) => {
      const built = await createCheckedSite({
      agentId: item.agentId,
      teamId: item.teamId,
      domain: item.domain,
      token,
        ip: visitor.ip,
      });
      if (built && built.id) {
        await pool.query(
          'UPDATE domain_pool_sites SET site_role = $2, updated_at = NOW() WHERE id = $1',
          [built.id, item.role || '']
        );
        built.siteRole = item.role || '';
      }
      return built;
    },
  });
  await setSetting(RR_KEY, String(result.cursor || 0));
  return result;
}

const preparingIds = new Set();
let prepRunning = false;

let accountKeyPromise = null;

function ensureAcmeAccountKey() {
  if (!accountKeyPromise) {
    accountKeyPromise = (async () => {
      const stored = await getSetting('acme_account_key');
      if (stored) {
        const pem = decryptSecret(stored);
        if (pem) return pem;
      }
      const created = await poolHttps.createAccountKey();
      await setSetting('acme_account_key', encryptSecret(created));
      return created;
    })().catch((err) => {
      accountKeyPromise = null;
      throw err;
    });
  }
  return accountKeyPromise;
}

async function markCoveredSites(poolId, apex, middle) {
  const { rows } = await pool.query(
    `SELECT id, host FROM domain_pool_sites
      WHERE pool_id = $1 AND status = 'active' AND wechat_state = 'safe'`,
    [poolId]
  );
  for (const row of rows) {
    if (!logic.hostCoveredByCert(row.host, apex, middle)) {
      await pool.query(
        'UPDATE domain_pool_sites SET https_ok = FALSE, updated_at = NOW() WHERE id = $1 AND https_ok = TRUE',
        [row.id]
      );
      continue;
    }
    const probed = await poolHttps.probeHttps(row.host);
    await pool.query(
      'UPDATE domain_pool_sites SET https_ok = $2, updated_at = NOW() WHERE id = $1',
      [row.id, probed.ok === true]
    );
  }
}

async function prepareDomainById(id) {
  const poolId = Number(id);
  if (!Number.isInteger(poolId) || preparingIds.has(poolId)) return;
  preparingIds.add(poolId);
  try {
    const { rows } = await pool.query('SELECT * FROM domain_pool WHERE id = $1', [poolId]);
    const row = rows[0];
    if (!row || row.usable !== true || row.status !== 'active' || row.wechat_state !== 'safe') return;
    if (logic.protectedApex(row.apex)) return;
    const sites = await pool.query(
      `SELECT middle_label FROM domain_pool_sites WHERE pool_id = $1 AND middle_label <> ''`,
      [poolId]
    );
    let middle = logic.chooseCertMiddle({
      certMiddle: row.cert_middle,
      siteMiddles: sites.rows.map((item) => item.middle_label),
      admissionMiddle: row.middle_label,
    });
    if (!middle) middle = logic.randomLabel();
    await pool.query(
      `UPDATE domain_pool
          SET cert_middle = $2, https_status = 'pending', https_error = '', updated_at = NOW()
        WHERE id = $1`,
      [poolId, middle]
    );
    const token = await readToken();
    const visitor = await getVisitorIp();
    await cloudflare.upsertAddressRecord({
      token,
      zoneId: row.zone_id,
      name: '*.' + middle + '.' + row.apex,
      content: visitor.ip,
    });
    const issued = await poolHttps.issueCertificate({
      apex: row.apex,
      middle,
      zoneId: row.zone_id,
      token,
      accountKeyPem: await ensureAcmeAccountKey(),
    });
    await pool.query(
      `UPDATE domain_pool
          SET cert_pem = $2,
              key_pem = $3,
              https_status = 'issued',
              https_ready = FALSE,
              https_not_after = $4,
              https_error = '',
              https_checked_at = NOW(),
              updated_at = NOW()
        WHERE id = $1`,
      [poolId, issued.fullchain, encryptSecret(issued.privkey), issued.notAfter]
    );
    if (process.env.POOL_HTTPS_APPLY === '1') {
      await poolHttps.applyIssuedCert({
        apex: row.apex,
        middle,
        fullchain: issued.fullchain,
        privkey: issued.privkey,
        serveRoot: row.admitted_level === 'root',
      });
    }
    const probed = await poolHttps.probeHttps(logic.probeHost(row.apex, middle));
    await pool.query(
      `UPDATE domain_pool
          SET https_ready = $2,
              https_status = CASE WHEN $2 THEN 'ready' ELSE 'issued' END,
              https_error = $3,
              https_checked_at = NOW(),
              updated_at = NOW()
        WHERE id = $1`,
      [poolId, probed.ok === true, probed.ok ? '' : String(probed.error || '').slice(0, 200)]
    );
    if (probed.ok) await markCoveredSites(poolId, row.apex, middle);
  } catch (err) {
    const message = cloudflare.redact(String((err && err.message) || err), '');
    await pool.query(
      `UPDATE domain_pool
          SET https_status = 'failed', https_error = $2, https_checked_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND https_status = 'pending'`,
      [poolId, message.slice(0, 300)]
    ).catch(() => {});
    console.error('[domain-pool] cert', message);
  } finally {
    preparingIds.delete(poolId);
  }
}

function scheduleCertPrep(poolId) {
  setImmediate(() => {
    prepareDomainById(poolId).catch((err) => console.error('[domain-pool] cert', err && err.message));
  });
}

async function prepareMissingCerts() {
  if (prepRunning) return;
  prepRunning = true;
  try {
    const { rows } = await pool.query(
      `SELECT id, apex, usable, status, wechat_state, https_status, cert_pem, https_not_after, https_checked_at
         FROM domain_pool
        WHERE usable = TRUE AND status = 'active' AND wechat_state = 'safe'
        ORDER BY id`
    );
    const needing = logic.domainsNeedingCert(rows.map((row) => ({
      id: row.id,
      apex: row.apex,
      usable: row.usable === true,
      status: row.status,
      wechatState: row.wechat_state || '',
      httpsStatus: row.https_status || '',
      certPem: row.cert_pem || '',
      notAfter: row.https_not_after ? new Date(row.https_not_after).getTime() : 0,
      httpsCheckedAt: row.https_checked_at ? new Date(row.https_checked_at).getTime() : 0,
    })), Date.now());
    await logic.mapWithConcurrency(needing, logic.CERT_PREP_CONCURRENCY, (row) => prepareDomainById(row.id));
  } finally {
    prepRunning = false;
  }
}

async function refreshHttpsReady() {
  const { rows } = await pool.query(
    `SELECT id, apex, cert_middle, https_ready
       FROM domain_pool
      WHERE usable = TRUE AND status = 'active' AND wechat_state = 'safe'
        AND cert_pem <> '' AND cert_middle <> '' AND https_status <> 'pending'`
  );
  for (const row of rows) {
    if (logic.protectedApex(row.apex)) continue;
    const probed = await poolHttps.probeHttps(logic.probeHost(row.apex, row.cert_middle));
    if (probed.ok !== (row.https_ready === true)) {
      await pool.query(
        `UPDATE domain_pool
            SET https_ready = $2,
                https_status = CASE WHEN $2 THEN 'ready' ELSE https_status END,
                https_error = $3,
                https_checked_at = NOW(),
                updated_at = NOW()
          WHERE id = $1`,
        [row.id, probed.ok === true, probed.ok ? '' : String(probed.error || '').slice(0, 200)]
      );
    }
    if (probed.ok) await markCoveredSites(row.id, row.apex, row.cert_middle);
  }
  await refreshBuiltHostTls();
}

async function listBuiltHosts() {
  const { rows } = await pool.query(
    `SELECT DISTINCT host
       FROM domain_pool_sites
      WHERE host <> '' AND status = 'active' AND wechat_state = 'safe'
      ORDER BY host`
  );
  return rows.map((row) => row.host).filter((host) => logic.http01HostAllowed(host));
}

async function refreshBuiltHostTls() {
  const { rows } = await pool.query(
    `SELECT s.id, s.host
       FROM domain_pool_sites s
      WHERE s.host <> '' AND s.status = 'active' AND s.wechat_state = 'safe'`
  );
  for (const row of rows) {
    if (!logic.http01HostAllowed(row.host)) continue;
    const probed = await poolHttps.probeHttps(row.host);
    await pool.query(
      'UPDATE domain_pool_sites SET https_ok = $2, updated_at = NOW() WHERE id = $1',
      [row.id, probed.ok === true]
    );
  }
}

async function listIssuedCerts() {
  const { rows } = await pool.query(
    `SELECT apex, cert_middle, cert_pem, key_pem, admitted_level
       FROM domain_pool
      WHERE cert_pem <> '' AND key_pem <> '' AND cert_middle <> ''
      ORDER BY apex`
  );
  const list = [];
  for (const row of rows) {
    if (logic.protectedApex(row.apex)) continue;
    const privkey = decryptSecret(row.key_pem);
    if (!privkey) continue;
    list.push({
      apex: row.apex,
      middle: row.cert_middle,
      fullchain: row.cert_pem,
      privkey,
      serveRoot: row.admitted_level === 'root',
    });
  }
  return list;
}


async function removeContinueDomains() {
  const { rows } = await pool.query(
    `SELECT id FROM domain_pool WHERE wechat_state = 'continue' OR wechat_status = '继续访问' ORDER BY id`
  );
  const ids = rows.map((r) => r.id);
  if (!ids.length) return { removedCount: 0, results: [] };
  const results = await removeDomains(ids);
  const removedCount = results.filter((r) => r.ok).length;
  return { removedCount, results };
}

async function syncExpiryDates({ onlyMissing = false } = {}) {
  const sql = onlyMissing
    ? 'SELECT id, apex FROM domain_pool WHERE expires_at IS NULL ORDER BY id'
    : 'SELECT id, apex FROM domain_pool ORDER BY id';
  const { rows } = await pool.query(sql);
  const results = [];
  await logic.mapWithConcurrency(rows, 5, async (row) => {
    const res = await domainExpiry.lookupDomainExpiry(row.apex, { timeoutMs: 10000 });
    if (res.ok && res.expiresAt) {
      await pool.query(
        'UPDATE domain_pool SET expires_at = $2, expiry_checked_at = NOW(), updated_at = NOW() WHERE id = $1',
        [row.id, res.expiresAt]
      );
      results.push({ id: row.id, apex: row.apex, ok: true, expiresAt: res.expiresAt });
    } else {
      await pool.query(
        'UPDATE domain_pool SET expiry_checked_at = NOW(), updated_at = NOW() WHERE id = $1',
        [row.id]
      );
      results.push({ id: row.id, apex: row.apex, ok: false, error: res.error || 'lookup failed' });
    }
  });
  return { total: rows.length, updated: results.filter((r) => r.ok).length, results };
}

let lastExpiryCleanupAt = 0;
async function cleanupExpiredDomains({ force = false } = {}) {
  const now = Date.now();
  if (!force && now - lastExpiryCleanupAt < 10 * 60 * 1000) return { skipped: true, removedCount: 0, results: [] };
  lastExpiryCleanupAt = now;
  const { rows } = await pool.query(
    'SELECT id, apex, expires_at FROM domain_pool WHERE expires_at IS NOT NULL AND expires_at <= NOW() ORDER BY id'
  );
  if (!rows.length) return { skipped: false, removedCount: 0, results: [] };
  const ids = rows.map((r) => r.id);
  const results = await removeDomains(ids);
  const removedCount = results.filter((r) => r.ok).length;
  console.log('[domain-pool] auto-deleted expired domains:', removedCount, rows.map((r) => r.apex).join(','));
  return { skipped: false, removedCount, results };
}

let maintenanceTimer = null;
let maintenanceRunning = false;

async function maintenanceTick() {
  if (maintenanceRunning) return { skipped: true };
  maintenanceRunning = true;
  const prep = prepareMissingCerts().catch((err) => console.error('[domain-pool] cert prep', err && err.message));
  try {
    await cleanupExpiredDomains().catch((err) => console.error('[domain-pool] expiry cleanup', err && err.message));
    const reviewed = await reviewActiveSites();
    await refreshHttpsReady();
    const preheated = await preheatOnce();
    return { reviewed, preheated };
  } finally {
    maintenanceRunning = false;
    prep.catch(() => {});
  }
}

async function refreshNow() {
  for (let i = 0; i < 60 && maintenanceRunning; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return maintenanceTick();
}

function startMaintenance() {
  if (maintenanceTimer) return;
  const tick = async () => {
    try {
      const summary = await maintenanceTick();
      if (summary && !summary.skipped && summary.preheated) {
        const created = (summary.preheated.created || []).length;
        console.log('[domain-pool] preheat created=' + created + ' complete=' + summary.preheated.complete);
        if ((summary.preheated.failedDomainIds || []).length) {
          console.log('[domain-pool] preheat skipped failed domains=' + summary.preheated.failedDomainIds.join(',') + ' next cursor=' + summary.preheated.cursor);
        }
      }
    } catch (err) {
      console.error('[domain-pool] maintenance', err && err.message);
    }
  };
  setTimeout(tick, 15 * 1000).unref();
  maintenanceTimer = setInterval(tick, 60 * 1000);
  if (maintenanceTimer.unref) maintenanceTimer.unref();
  console.log('[domain-pool] preheat started, interval=60000ms');
}

module.exports = {
  reservedApex,
  validIpv4,
  tokenHint,
  presentAdminToken,
  encryptSecret,
  decryptSecret,
  publicSettings,
  saveSettings,
  getVisitorIp,
  getCloudflareToken: readToken,
  listPool,
  listZones,
  importZones,
  recheck,
  removeDomains,
  removeContinueDomains,
  syncExpiryDates,
  cleanupExpiredDomains,
  applyVisitorIp,
  ensureDefaults,
  listForTeam,
  listAgentLinks,
  isPoolDomain,
  assignForTeam,
  releaseAgent,
  hostForTeam,
  hostForAgent,
  hostsForAgents,
  lookupBinding,
  listUsableHosts,
  listIssuedCerts,
  listBuiltHosts,
  startMaintenance,
  refreshNow,
};


