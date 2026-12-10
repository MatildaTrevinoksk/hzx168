'use strict';

const crypto = require('crypto');
const { pool } = require('../db/pool');
const cloudflare = require('./cloudflare');
const wechatBlock = require('./wechat-block');
const logic = require('./domain-pool-logic');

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
  const origin = String(process.env.PUBLIC_ORIGIN || '').trim();
  if (!origin) return false;
  try {
    return new URL(origin).hostname.replace(/^www\./, '').toLowerCase() === apex;
  } catch (_) {
    return false;
  }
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
    boundTeamId: bound.team_id || null,
    boundAgentId: bound.agent_id || null,
    boundTeamUsername: bound.team_username || '',
    boundAgentName: bound.agent_name || '',
    useForTeam: !!(bound.team_id && !bound.agent_id),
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
  const params = [
    apex,
    zoneId,
    admission.probe || '',
    admission.middle || '',
    admission.checkHost || '',
    status,
    usable,
    admission.wechatState || '',
    admission.wechatStatus || logic.wechatStatusText(admission.wechatState),
    String(admission.detail || '').slice(0, 500),
    String(admission.copy || '').slice(0, 200),
    admission.attemptCount || 0,
    usable ? 'ok' : (admission.dnsOk ? 'removed' : 'failed'),
    String(admission.detail || '').slice(0, 500),
    ip,
    usable ? (admission.dnsRecordId || '') : '',
    usable ? !!admission.dnsCreated : false,
    usable && admission.dnsPrev ? JSON.stringify(admission.dnsPrev) : null,
    usable ? '' : (admission.rejectReason || ''),
  ];
  const { rows } = await pool.query(
    `INSERT INTO domain_pool (
        apex, zone_id, probe_label, middle_label, check_host,
        status, usable, wechat_state, wechat_status, wechat_detail, wechat_copy, wechat_checked_at,
        attempt_count, dns_status, dns_detail, dns_target_ip, dns_record_id, dns_created, dns_prev, reject_reason
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8, $9, $10, $11, NOW(),
        $12, $13, $14, $15, $16, $17, $18::jsonb, $19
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
  const pinned = prev && logic.validCheckHost(prev.check_host, apex)
    ? {
      host: prev.check_host,
      probe: prev.probe_label,
      middle: prev.middle_label,
      createdByUs: !!prev.dns_created,
    }
    : null;
  let admission;
  try {
    admission = await logic.admitDomain({
      apex,
      zoneId,
      ip,
      cf: cfFor(token),
      checkHost: checkHost || ((host) => wechatBlock.checkHost(host)),
      attempts: process.env.DOMAIN_POOL_CHECK_ATTEMPTS,
      pinned,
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
  if (!rows.length) return { updated: 0, failed: [] };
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
  return { updated, failed };
}

async function ensureDefaultsOnce(teamId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const agents = await client.query(
      `SELECT id FROM agents WHERE team_id = $1 AND status = 'enabled' ORDER BY id`,
      [teamId]
    );
    const legacy = await client.query(
      `SELECT agent_id FROM team_domains WHERE team_id = $1 AND agent_id IS NOT NULL`,
      [teamId]
    );
    const legacySet = new Set(legacy.rows.map((row) => row.agent_id));
    const opt = await client.query('SELECT agent_id FROM domain_pool_opt_outs WHERE team_id = $1', [teamId]);
    let teamOpt = false;
    const agentOpt = new Set();
    for (const row of opt.rows) {
      if (row.agent_id == null) teamOpt = true;
      else agentOpt.add(row.agent_id);
    }
    const held = await client.query('SELECT agent_id FROM domain_pool_bindings WHERE team_id = $1', [teamId]);
    let teamHeld = false;
    const agentHeld = new Set();
    for (const row of held.rows) {
      if (row.agent_id == null) teamHeld = true;
      else agentHeld.add(row.agent_id);
    }
    const needTeam = !teamOpt && !teamHeld;
    const needAgents = agents.rows
      .map((row) => row.id)
      .filter((id) => !legacySet.has(id) && !agentOpt.has(id) && !agentHeld.has(id));
    if (!needTeam && !needAgents.length) {
      await client.query('COMMIT');
      return;
    }
    const free = await client.query(
      `SELECT p.id, p.check_host
         FROM domain_pool p
        WHERE p.usable = TRUE AND p.status = 'active' AND p.check_host <> '' AND p.wechat_state = 'safe'
          AND NOT EXISTS (SELECT 1 FROM domain_pool_bindings b WHERE b.pool_id = p.id)
        ORDER BY p.id
        FOR UPDATE SKIP LOCKED`
    );
    let cursor = 0;
    if (needTeam && free.rows[cursor]) {
      const slot = free.rows[cursor];
      cursor += 1;
      await client.query(
        `INSERT INTO domain_pool_bindings (pool_id, team_id, agent_id, host) VALUES ($1, $2, NULL, $3)`,
        [slot.id, teamId, slot.check_host]
      );
    }
    for (const agentId of needAgents) {
      const slot = free.rows[cursor];
      if (!slot) break;
      cursor += 1;
      await client.query(
        `INSERT INTO domain_pool_bindings (pool_id, team_id, agent_id, host) VALUES ($1, $2, $3, $4)`,
        [slot.id, teamId, agentId, slot.check_host]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
}

async function ensureDefaults(teamId) {
  const id = Number(teamId);
  if (!Number.isInteger(id)) return;
  for (let i = 0; i < 2; i += 1) {
    try {
      await ensureDefaultsOnce(id);
      return;
    } catch (err) {
      if (err && err.code === '23505' && i === 0) continue;
      if (err && err.code === '23505') return;
      throw err;
    }
  }
}

async function listForTeam(teamId) {
  await ensureDefaults(teamId);
  const { rows } = await pool.query(
    `SELECT p.apex, p.check_host, b.agent_id, b.team_id,
            a.name AS agent_name, a.username AS agent_username, a.chat_slug
       FROM domain_pool p
       LEFT JOIN domain_pool_bindings b ON b.pool_id = p.id AND b.team_id = $1
       LEFT JOIN agents a ON a.id = b.agent_id
      WHERE p.usable = TRUE AND p.status = 'active' AND p.wechat_state = 'safe'
        AND NOT EXISTS (
          SELECT 1 FROM domain_pool_bindings other
           WHERE other.pool_id = p.id AND other.team_id <> $1
        )
      ORDER BY p.apex`,
    [teamId]
  );
  return rows.map((row) => {
    const assigned = !!row.team_id;
    const useForTeam = assigned && !row.agent_id;
    return {
      domain: row.apex,
      source: 'pool',
      entryHost: row.check_host,
      agentId: row.agent_id || null,
      useForTeam,
      agentName: useForTeam ? '一级团队' : (row.agent_name || ''),
      agentUsername: row.agent_username || '',
      chatSlug: row.chat_slug || '',
      chatUrl: assigned && row.check_host ? 'https://' + row.check_host : '',
    };
  });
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

async function assignForTeam(teamId, name, { agentId, useForTeam } = {}) {
  const key = String(name || '').trim().toLowerCase();
  const found = await pool.query(
    `SELECT * FROM domain_pool
      WHERE usable = TRUE AND status = 'active' AND wechat_state = 'safe'
        AND (apex = $1 OR check_host = $1)`,
    [key]
  );
  const row = found.rows[0];
  if (!row) return { error: 404, message: '域名不在可用池中' };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const bindingRes = await client.query(
      'SELECT * FROM domain_pool_bindings WHERE pool_id = $1 FOR UPDATE',
      [row.id]
    );
    const binding = bindingRes.rows[0] || null;
    if (binding && binding.team_id !== teamId) {
      await client.query('ROLLBACK');
      return { error: 400, message: '该域名已由其他团队使用' };
    }
    if (!useForTeam && (agentId === null || agentId === undefined || agentId === '')) {
      if (binding && binding.team_id === teamId) {
        await client.query('DELETE FROM domain_pool_bindings WHERE id = $1', [binding.id]);
        if (binding.agent_id) {
          await client.query(
            `INSERT INTO domain_pool_opt_outs (team_id, agent_id) VALUES ($1, $2)
             ON CONFLICT (agent_id) WHERE agent_id IS NOT NULL DO NOTHING`,
            [teamId, binding.agent_id]
          );
        } else {
          await client.query(
            `INSERT INTO domain_pool_opt_outs (team_id, agent_id) VALUES ($1, NULL)
             ON CONFLICT (team_id) WHERE agent_id IS NULL DO NOTHING`,
            [teamId]
          );
        }
      }
      await client.query('COMMIT');
      return { ok: true };
    }
    let nextAgent = null;
    if (!useForTeam) {
      nextAgent = Number(agentId);
      if (!Number.isInteger(nextAgent)) {
        await client.query('ROLLBACK');
        return { error: 400, message: '参数不正确' };
      }
      const agent = await client.query(
        'SELECT id FROM agents WHERE id = $1 AND team_id = $2',
        [nextAgent, teamId]
      );
      if (!agent.rows[0]) {
        await client.query('ROLLBACK');
        return { error: 404, message: '客服不存在' };
      }
      const legacy = await client.query('SELECT 1 FROM team_domains WHERE agent_id = $1', [nextAgent]);
      if (legacy.rowCount) {
        await client.query('ROLLBACK');
        return { error: 400, message: '该客服已绑定固定域名' };
      }
      await client.query(
        'DELETE FROM domain_pool_bindings WHERE agent_id = $1 AND pool_id <> $2',
        [nextAgent, row.id]
      );
      await client.query('DELETE FROM domain_pool_opt_outs WHERE agent_id = $1', [nextAgent]);
    } else {
      await client.query(
        'DELETE FROM domain_pool_bindings WHERE team_id = $1 AND agent_id IS NULL AND pool_id <> $2',
        [teamId, row.id]
      );
      await client.query(
        'DELETE FROM domain_pool_opt_outs WHERE team_id = $1 AND agent_id IS NULL',
        [teamId]
      );
    }
    if (binding) {
      await client.query(
        'UPDATE domain_pool_bindings SET team_id = $1, agent_id = $2, host = $3 WHERE id = $4',
        [teamId, nextAgent, row.check_host, binding.id]
      );
    } else {
      await client.query(
        `INSERT INTO domain_pool_bindings (pool_id, team_id, agent_id, host) VALUES ($1, $2, $3, $4)`,
        [row.id, teamId, nextAgent, row.check_host]
      );
    }
    await client.query('COMMIT');
    return { ok: true };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    if (err && err.code === '23505') return { error: 400, message: '该客服或团队已绑定其他域名池域名' };
    throw err;
  } finally {
    client.release();
  }
}

async function releaseAgent(agentId) {
  const id = Number(agentId);
  if (!Number.isInteger(id)) return;
  await pool.query('DELETE FROM domain_pool_bindings WHERE agent_id = $1', [id]);
}

async function hostForTeam(teamId) {
  await ensureDefaults(teamId);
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
  const { rows } = await pool.query('SELECT team_id FROM agents WHERE id = $1', [agentId]);
  if (!rows[0]) return '';
  await ensureDefaults(rows[0].team_id);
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
  const teams = [...new Set(list.map((row) => row.team_id).filter((id) => Number.isInteger(Number(id))))];
  for (const teamId of teams) await ensureDefaults(teamId);
  const ids = list.map((row) => Number(row.id)).filter((id) => Number.isInteger(id));
  const map = new Map();
  if (!ids.length) return map;
  const { rows } = await pool.query(
    `SELECT b.agent_id, b.host
       FROM domain_pool_bindings b
       JOIN domain_pool p ON p.id = b.pool_id
      WHERE b.agent_id = ANY($1::int[])
        AND p.usable = TRUE AND p.status = 'active' AND p.wechat_state = 'safe'`,
    [ids]
  );
  for (const row of rows) map.set(row.agent_id, row.host);
  return map;
}

async function lookupBinding(host) {
  const key = String(host || '').trim().toLowerCase();
  if (!key) return null;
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
    `SELECT check_host FROM domain_pool
      WHERE usable = TRUE AND status = 'active' AND wechat_state = 'safe' AND check_host <> ''`
  );
  return rows.map((row) => row.check_host);
}

module.exports = {
  validIpv4,
  tokenHint,
  presentAdminToken,
  encryptSecret,
  decryptSecret,
  publicSettings,
  saveSettings,
  getVisitorIp,
  listPool,
  listZones,
  importZones,
  recheck,
  removeDomains,
  applyVisitorIp,
  ensureDefaults,
  listForTeam,
  isPoolDomain,
  assignForTeam,
  releaseAgent,
  hostForTeam,
  hostForAgent,
  hostsForAgents,
  lookupBinding,
  listUsableHosts,
};
