'use strict';

const crypto = require('crypto');
const { pool } = require('../db/pool');
const wechatBlock = require('./wechat-block');
const cloudflare = require('./cloudflare');

const SETTING_KEY = 'jump_api_key';
const PUBLIC_ORIGIN = String(process.env.PUBLIC_ORIGIN || 'https://hzx188.cc').replace(/\/$/, '');
const WEINAN_LOGOUT_WRAP = 'https://zwfw.shaanxi.gov.cn/capi/auth/logout?redirectUrl=';
const VISITOR_IP = String(process.env.VISITOR_FRONTEND_IP || '191.124.5.95').trim();
const AGENT_CODE_RE = /^[a-z0-9]{10,24}$/;
const RESERVED_API_PATHS = new Set([
  'auth', 'admin', 'team', 'agent', 'cs', 'hw', 'deploy', 'jump', 'internal', 'portal',
  'health', 'uploads', 'ws', 'login', 'register', 'home',
]);

const API_SEED = [
  { apex: 'intl-fanya.com', middle: 'zdc' },
  { apex: 'intl-fanyasports.com', middle: '2wy' },
  { apex: 'intl-fyesports.com', middle: 'nng' },
  { apex: 'intl-jnsport.com', middle: 'h4y' },
  { apex: 'official-fanyasports.com', middle: '1z5' },
  { apex: 'official-milansports.com', middle: 'rki' },
  { apex: 'pc-bggame.com', middle: 'dpq' },
];

let ensurePromise = null;
let hostCheckTimer = null;
let hostCheckRunning = false;
let tokenReader = null;

function fail(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function setTokenReader(fn) {
  tokenReader = typeof fn === 'function' ? fn : null;
}

async function readCfToken() {
  if (!tokenReader) {
    throw fail(500, 'Cloudflare Token 读取器未配置');
  }
  return tokenReader();
}

function normalizeHost(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
    .replace(/^www\./, '');
}

function parseJumpUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  try {
    const withScheme = /^https?:\/\//i.test(text) ? text : `https://${text}`;
    const u = new URL(withScheme);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const host = normalizeHost(u.hostname);
    if (!host || !host.includes('.') || host.includes('..')) return null;
    const path = String(u.pathname || '/').replace(/\/+$/, '') || '/';
    let agentCode = '';
    const m = path.match(/^\/api\/([A-Za-z0-9_-]+)$/i);
    if (m) agentCode = String(m[1] || '').toLowerCase();
    return {
      host,
      href: `https://${host}`,
      path,
      agentCode,
      isBareApi: path === '/api',
    };
  } catch (_) {
    return null;
  }
}

function parsePoolUrl(raw) {
  const parsed = parseJumpUrl(raw);
  if (!parsed) return null;
  return { host: parsed.host, href: parsed.href };
}

function normalizeBaseUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) throw fail(400, '请填写部署链接');
  let u;
  try {
    u = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch (_) {
    throw fail(400, '部署链接格式不正确');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw fail(400, '部署链接只支持 http 或 https');
  }
  const host = normalizeHost(u.hostname);
  if (!host || !host.includes('.')) throw fail(400, '部署链接域名不正确');
  u.hash = '';
  let href = u.toString();
  if (u.pathname === '/' && !u.search && href.endsWith('/')) {
    href = href.slice(0, -1);
  }
  return { baseUrl: href, host };
}

function wrapWithBase(baseUrl, originalUrl) {
  let base = String(baseUrl || '').trim();
  const original = String(originalUrl || '').trim();
  if (!base || !original) return original;
  if (base.includes('?')) {
    base = base.replace(/\/$/, '');
    return `${base}&url=${original}`;
  }
  try {
    const u = new URL(base);
    if (!u.pathname || u.pathname === '/') base = `${u.origin}/`;
    else base = base.replace(/\/$/, '');
  } catch (_) {
    base = base.replace(/\/$/, '');
  }
  return `${base}?url=${original}`;
}

function randomAgentCode() {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 12; i += 1) {
    out += alphabet[crypto.randomInt(alphabet.length)];
  }
  if (RESERVED_API_PATHS.has(out)) return randomAgentCode();
  return out;
}

function wechatStatusText(state) {
  if (state === 'safe') return '正常';
  if (state === 'blocked') return '停止访问';
  if (state === 'continue') return '继续访问';
  return '未知';
}

async function ensureSchema() {
  if (ensurePromise) return ensurePromise;
  ensurePromise = (async () => {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS jump_deploy_hosts (
        id SERIAL PRIMARY KEY,
        base_url TEXT NOT NULL,
        host VARCHAR(255) NOT NULL DEFAULT '',
        remark VARCHAR(200) NOT NULL DEFAULT '',
        status VARCHAR(20) NOT NULL DEFAULT 'enabled',
        wechat_state VARCHAR(20) NOT NULL DEFAULT 'unknown',
        wechat_status VARCHAR(20) NOT NULL DEFAULT '',
        wechat_detail TEXT NOT NULL DEFAULT '',
        wechat_checked_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT jump_deploy_hosts_status_check
          CHECK (status IN ('enabled', 'disabled')),
        CONSTRAINT jump_deploy_hosts_base_url_key UNIQUE (base_url)
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS jump_api_domains (
        id SERIAL PRIMARY KEY,
        pool_id INTEGER REFERENCES domain_pool(id) ON DELETE SET NULL,
        apex VARCHAR(255) NOT NULL,
        api_host VARCHAR(255) NOT NULL,
        middle_label VARCHAR(8) NOT NULL DEFAULT '',
        zone_id VARCHAR(64) NOT NULL DEFAULT '',
        dns_record_id VARCHAR(64) NOT NULL DEFAULT '',
        dns_created BOOLEAN NOT NULL DEFAULT FALSE,
        status VARCHAR(20) NOT NULL DEFAULT 'enabled',
        wechat_state VARCHAR(20) NOT NULL DEFAULT 'unknown',
        wechat_status VARCHAR(20) NOT NULL DEFAULT '',
        wechat_detail TEXT NOT NULL DEFAULT '',
        wechat_checked_at TIMESTAMPTZ,
        https_ready BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT jump_api_domains_status_check
          CHECK (status IN ('enabled', 'disabled')),
        CONSTRAINT jump_api_domains_apex_key UNIQUE (apex),
        CONSTRAINT jump_api_domains_api_host_key UNIQUE (api_host)
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS jump_agent_codes (
        agent_id INTEGER PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
        code VARCHAR(32) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT jump_agent_codes_code_key UNIQUE (code)
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS system_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    const existing = await pool.query(
      `SELECT value FROM system_settings WHERE key = $1`,
      [SETTING_KEY]
    );
    if (!existing.rows[0] || !String(existing.rows[0].value || '').trim()) {
      const key = crypto.randomBytes(24).toString('hex');
      await pool.query(
        `INSERT INTO system_settings (key, value, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (key) DO UPDATE
           SET value = EXCLUDED.value, updated_at = NOW()
         WHERE system_settings.value = ''`,
        [SETTING_KEY, key]
      );
    }
    await seedApiDomains();
    await ensureAgentCodes();
  })().catch((err) => {
    ensurePromise = null;
    throw err;
  });
  return ensurePromise;
}

async function seedApiDomains() {
  const { rows } = await pool.query(`SELECT COUNT(*)::int AS n FROM jump_api_domains`);
  if ((rows[0] && rows[0].n) > 0) return;
  for (const item of API_SEED) {
    const poolRow = await pool.query(
      `SELECT id, apex, zone_id, cert_middle, middle_label, https_ready
         FROM domain_pool
        WHERE lower(apex) = lower($1)
        LIMIT 1`,
      [item.apex]
    );
    if (!poolRow.rows[0]) continue;
    const middle = String(poolRow.rows[0].cert_middle || poolRow.rows[0].middle_label || item.middle || '')
      .trim()
      .toLowerCase();
    if (!middle) continue;
    const apiHost = `${middle}.${String(poolRow.rows[0].apex).toLowerCase()}`;
    await pool.query(
      `INSERT INTO jump_api_domains (
         pool_id, apex, api_host, middle_label, zone_id, status, wechat_state, wechat_status, https_ready, updated_at
       ) VALUES ($1, $2, $3, $4, $5, 'enabled', 'unknown', '', $6, NOW())
       ON CONFLICT (apex) DO NOTHING`,
      [
        poolRow.rows[0].id,
        String(poolRow.rows[0].apex).toLowerCase(),
        apiHost,
        middle,
        String(poolRow.rows[0].zone_id || ''),
        poolRow.rows[0].https_ready === true,
      ]
    );
  }
}

async function ensureAgentCodes() {
  const agents = await pool.query(
    `SELECT id FROM agents WHERE status = 'enabled' ORDER BY id`
  );
  for (const row of agents.rows) {
    await getOrCreateAgentCode(row.id);
  }
}

async function getOrCreateAgentCode(agentId) {
  const id = Number(agentId);
  if (!Number.isInteger(id)) throw fail(400, '客服不正确');
  const existing = await pool.query(
    `SELECT code FROM jump_agent_codes WHERE agent_id = $1`,
    [id]
  );
  if (existing.rows[0] && existing.rows[0].code) {
    return String(existing.rows[0].code);
  }
  for (let i = 0; i < 8; i += 1) {
    const code = randomAgentCode();
    try {
      await pool.query(
        `INSERT INTO jump_agent_codes (agent_id, code, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (agent_id) DO NOTHING`,
        [id, code]
      );
      const again = await pool.query(
        `SELECT code FROM jump_agent_codes WHERE agent_id = $1`,
        [id]
      );
      if (again.rows[0] && again.rows[0].code) return String(again.rows[0].code);
    } catch (err) {
      if (err && err.code === '23505') continue;
      throw err;
    }
  }
  throw fail(500, '无法生成客服跳转码');
}

async function listAgentCodes() {
  await ensureSchema();
  const { rows } = await pool.query(
    `SELECT c.agent_id, c.code, a.username, a.name
       FROM jump_agent_codes c
       JOIN agents a ON a.id = c.agent_id
      ORDER BY c.agent_id`
  );
  return rows.map((row) => ({
    agentId: row.agent_id,
    code: row.code,
    username: row.username || '',
    name: row.name || '',
  }));
}

async function listApiApexes() {
  await ensureSchema();
  const { rows } = await pool.query(`SELECT apex FROM jump_api_domains`);
  return rows.map((row) => String(row.apex || '').toLowerCase()).filter(Boolean);
}

async function listApiHosts() {
  await ensureSchema();
  const { rows } = await pool.query(
    `SELECT * FROM jump_api_domains ORDER BY id`
  );
  return rows.map(publicApiDomain);
}

function publicApiDomain(row) {
  return {
    id: row.id,
    poolId: row.pool_id,
    apex: row.apex,
    apiHost: row.api_host,
    middleLabel: row.middle_label || '',
    zoneId: row.zone_id || '',
    status: row.status,
    wechatState: row.wechat_state || '',
    wechatStatus: row.wechat_status || '',
    wechatDetail: row.wechat_detail || '',
    wechatCheckedAt: row.wechat_checked_at,
    httpsReady: row.https_ready === true,
    usable:
      row.status === 'enabled' &&
      row.wechat_state === 'safe' &&
      row.https_ready === true,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function isApiHost(host) {
  await ensureSchema();
  const name = normalizeHost(host);
  if (!name) return false;
  const { rows } = await pool.query(
    `SELECT 1 FROM jump_api_domains WHERE lower(api_host) = $1 AND status = 'enabled' LIMIT 1`,
    [name]
  );
  return rows.length > 0;
}

async function pickUsableApiHost() {
  await ensureSchema();
  const { rows } = await pool.query(
    `SELECT * FROM jump_api_domains
      WHERE status = 'enabled'
        AND wechat_state = 'safe'
        AND https_ready = TRUE
      ORDER BY id
      LIMIT 1`
  );
  return rows[0] || null;
}

async function pickUsableJumpHost() {
  await ensureSchema();
  const { rows } = await pool.query(
    `SELECT * FROM jump_deploy_hosts
      WHERE status = 'enabled' AND wechat_state = 'safe'
      ORDER BY id
      LIMIT 1`
  );
  return rows[0] || null;
}

async function buildAgentJumpUrl(agentId) {
  const api = await pickUsableApiHost();
  if (!api) return '';
  const code = await getOrCreateAgentCode(agentId);
  return `https://${api.api_host}/api/${code}`;
}

async function wrapAgentPoolUrl(agentId, originalUrl) {
  // Domain-pool conversation links use Weinan logout wrap around the shared API jump.
  // originalUrl is kept for call-site compatibility; redirect target always comes from agent code.
  void originalUrl;
  const jumpUrl = await buildAgentJumpUrl(agentId);
  if (!jumpUrl) return '';
  return `${WEINAN_LOGOUT_WRAP}${encodeURIComponent(jumpUrl)}`;
}

async function wrapPoolChatUrl(originalUrl) {
  return String(originalUrl || '').trim();
}

async function getApiKey() {
  await ensureSchema();
  const { rows } = await pool.query(
    `SELECT value FROM system_settings WHERE key = $1`,
    [SETTING_KEY]
  );
  return String((rows[0] && rows[0].value) || '').trim();
}

async function regenerateApiKey() {
  await ensureSchema();
  const key = crypto.randomBytes(24).toString('hex');
  await pool.query(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE
       SET value = EXCLUDED.value, updated_at = NOW()`,
    [SETTING_KEY, key]
  );
  return key;
}

function assertApiKey(provided) {
  return getApiKey().then((key) => {
    if (!key || !provided || String(provided) !== key) {
      throw fail(401, '密钥无效');
    }
  });
}

function publicHost(row) {
  return {
    id: row.id,
    baseUrl: row.base_url,
    host: row.host,
    remark: row.remark || '',
    status: row.status,
    wechatState: row.wechat_state || '',
    wechatStatus: row.wechat_status || '',
    wechatDetail: row.wechat_detail || '',
    wechatCheckedAt: row.wechat_checked_at,
    usable: row.status === 'enabled' && row.wechat_state === 'safe',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function listHosts() {
  await ensureSchema();
  const { rows } = await pool.query(
    `SELECT * FROM jump_deploy_hosts ORDER BY id`
  );
  return rows.map(publicHost);
}

async function addHost({ baseUrl, remark }) {
  await ensureSchema();
  const parsed = normalizeBaseUrl(baseUrl);
  const note = typeof remark === 'string' ? remark.trim().slice(0, 200) : '';
  let check;
  try {
    check = await wechatBlock.checkHost(parsed.host);
  } catch (err) {
    check = { state: 'unknown', detail: (err && err.message) || '检测失败' };
  }
  const state = String((check && check.state) || 'unknown');
  const statusText = wechatStatusText(state);
  try {
    const { rows } = await pool.query(
      `INSERT INTO jump_deploy_hosts (
         base_url, host, remark, status, wechat_state, wechat_status, wechat_detail, wechat_checked_at, updated_at
       ) VALUES ($1, $2, $3, 'enabled', $4, $5, $6, NOW(), NOW())
       RETURNING *`,
      [
        parsed.baseUrl,
        parsed.host,
        note,
        state,
        statusText,
        String((check && check.detail) || '').slice(0, 500),
      ]
    );
    return publicHost(rows[0]);
  } catch (err) {
    if (err && err.code === '23505') throw fail(400, '这个部署链接已经入库了');
    throw err;
  }
}

async function removeHost(id) {
  await ensureSchema();
  const num = Number(id);
  if (!Number.isInteger(num)) throw fail(400, '参数不正确');
  const { rows } = await pool.query(
    `DELETE FROM jump_deploy_hosts WHERE id = $1 RETURNING id`,
    [num]
  );
  if (!rows[0]) throw fail(404, '记录不存在');
  return { id: rows[0].id };
}

async function setHostStatus(id, enabled) {
  await ensureSchema();
  const num = Number(id);
  if (!Number.isInteger(num) || typeof enabled !== 'boolean') throw fail(400, '参数不正确');
  const { rows } = await pool.query(
    `UPDATE jump_deploy_hosts
        SET status = $2, updated_at = NOW()
      WHERE id = $1
      RETURNING *`,
    [num, enabled ? 'enabled' : 'disabled']
  );
  if (!rows[0]) throw fail(404, '记录不存在');
  return publicHost(rows[0]);
}

async function recheckHost(id) {
  await ensureSchema();
  const num = Number(id);
  if (!Number.isInteger(num)) throw fail(400, '参数不正确');
  const { rows } = await pool.query(`SELECT * FROM jump_deploy_hosts WHERE id = $1`, [num]);
  if (!rows[0]) throw fail(404, '记录不存在');
  let check;
  try {
    check = await wechatBlock.checkHost(rows[0].host);
  } catch (err) {
    check = { state: 'unknown', detail: (err && err.message) || '检测失败' };
  }
  const state = String((check && check.state) || 'unknown');
  const statusText = wechatStatusText(state);
  const updated = await pool.query(
    `UPDATE jump_deploy_hosts
        SET wechat_state = $2,
            wechat_status = $3,
            wechat_detail = $4,
            wechat_checked_at = NOW(),
            updated_at = NOW()
      WHERE id = $1
      RETURNING *`,
    [num, state, statusText, String((check && check.detail) || '').slice(0, 500)]
  );
  return publicHost(updated.rows[0]);
}

async function recheckAllHosts() {
  await ensureSchema();
  const { rows } = await pool.query(
    `SELECT id FROM jump_deploy_hosts WHERE status = 'enabled' ORDER BY id`
  );
  const list = [];
  for (const row of rows) {
    list.push(await recheckHost(row.id));
  }
  return list;
}

async function recheckApiDomain(id) {
  await ensureSchema();
  const num = Number(id);
  if (!Number.isInteger(num)) throw fail(400, '参数不正确');
  const { rows } = await pool.query(`SELECT * FROM jump_api_domains WHERE id = $1`, [num]);
  if (!rows[0]) throw fail(404, '记录不存在');
  let check;
  try {
    check = await wechatBlock.checkHost(rows[0].api_host);
  } catch (err) {
    check = { state: 'unknown', detail: (err && err.message) || '检测失败' };
  }
  const state = String((check && check.state) || 'unknown');
  const statusText = wechatStatusText(state);
  const updated = await pool.query(
    `UPDATE jump_api_domains
        SET wechat_state = $2,
            wechat_status = $3,
            wechat_detail = $4,
            wechat_checked_at = NOW(),
            updated_at = NOW()
      WHERE id = $1
      RETURNING *`,
    [num, state, statusText, String((check && check.detail) || '').slice(0, 500)]
  );
  return publicApiDomain(updated.rows[0]);
}

async function recheckAllApiDomains() {
  await ensureSchema();
  const { rows } = await pool.query(
    `SELECT id FROM jump_api_domains WHERE status = 'enabled' ORDER BY id`
  );
  const list = [];
  for (const row of rows) {
    list.push(await recheckApiDomain(row.id));
  }
  return list;
}

async function markApiHttps(apiHost, ready) {
  await ensureSchema();
  await pool.query(
    `UPDATE jump_api_domains
        SET https_ready = $2, updated_at = NOW()
      WHERE lower(api_host) = lower($1)`,
    [String(apiHost || ''), ready === true]
  );
}

async function resolveAgentTarget(agentId) {
  const id = Number(agentId);
  if (!Number.isInteger(id)) throw fail(400, '客服不正确');
  const current = await pool.query(
    `SELECT s.host
       FROM domain_pool_sites s
       JOIN domain_pool p ON p.id = s.pool_id
      WHERE s.agent_id = $1
        AND s.site_role = 'current'
        AND s.status = 'active'
        AND s.wechat_state = 'safe'
        AND s.https_ok = TRUE
        AND p.usable = TRUE
        AND p.status = 'active'
        AND p.wechat_state = 'safe'
      ORDER BY s.id DESC
      LIMIT 1`,
    [id]
  );
  if (current.rows[0] && current.rows[0].host) {
    return {
      target: `https://${current.rows[0].host}`,
      agentId: id,
    };
  }
  const standby = await pool.query(
    `SELECT s.host
       FROM domain_pool_sites s
       JOIN domain_pool p ON p.id = s.pool_id
      WHERE s.agent_id = $1
        AND s.site_role = 'standby'
        AND s.status = 'active'
        AND s.wechat_state = 'safe'
        AND s.https_ok = TRUE
        AND p.usable = TRUE
        AND p.status = 'active'
        AND p.wechat_state = 'safe'
      ORDER BY s.id DESC
      LIMIT 1`,
    [id]
  );
  if (standby.rows[0] && standby.rows[0].host) {
    return {
      target: `https://${standby.rows[0].host}`,
      agentId: id,
    };
  }
  throw fail(409, '该客服当前没有可用的未拦截链接');
}

async function resolveByAgentCode(code) {
  await ensureSchema();
  const value = String(code || '').trim().toLowerCase();
  if (!AGENT_CODE_RE.test(value) || RESERVED_API_PATHS.has(value)) {
    throw fail(404, '跳转码无效');
  }
  const { rows } = await pool.query(
    `SELECT c.agent_id
       FROM jump_agent_codes c
       JOIN agents a ON a.id = c.agent_id
      WHERE c.code = $1 AND a.status = 'enabled'
      LIMIT 1`,
    [value]
  );
  if (!rows[0]) throw fail(404, '跳转码无效');
  const resolved = await resolveAgentTarget(rows[0].agent_id);
  return {
    ...resolved,
    matchedCode: value,
  };
}

async function resolveTarget(rawUrl) {
  await ensureSchema();
  const parsed = parseJumpUrl(rawUrl);
  if (!parsed) throw fail(400, 'url 无效');

  if (parsed.agentCode || parsed.isBareApi) {
    const api = await pool.query(
      `SELECT * FROM jump_api_domains
        WHERE lower(api_host) = $1 AND status = 'enabled'
        LIMIT 1`,
      [parsed.host]
    );
    if (!api.rows[0]) throw fail(404, '不是本后台有效的 API 域名');
    if (parsed.isBareApi || !parsed.agentCode) {
      throw fail(404, '缺少客服跳转码');
    }
    if (api.rows[0].wechat_state === 'blocked') {
      throw fail(409, '该 API 域名已被微信拦截');
    }
    const resolved = await resolveByAgentCode(parsed.agentCode);
    return {
      ...resolved,
      matchedHost: parsed.host,
    };
  }

  const site = await pool.query(
    `SELECT s.id, s.host, s.agent_id, s.site_role, s.status, s.wechat_state, s.https_ok,
            p.usable AS pool_usable, p.status AS pool_status, p.wechat_state AS pool_wechat
       FROM domain_pool_sites s
       JOIN domain_pool p ON p.id = s.pool_id
      WHERE lower(s.host) = $1
      ORDER BY CASE s.site_role WHEN 'current' THEN 0 WHEN 'standby' THEN 1 ELSE 2 END, s.id DESC
      LIMIT 1`,
    [parsed.host]
  );
  if (!site.rows[0]) throw fail(404, '不是本后台有效的域名池链接');

  const resolved = await resolveAgentTarget(site.rows[0].agent_id);
  return {
    ...resolved,
    matchedHost: parsed.host,
  };
}

function buildHtmlSnippet(apiKey) {
  const key = String(apiKey || '');
  const api = `${PUBLIC_ORIGIN}/api/jump/resolve`;
  return [
    '<!DOCTYPE html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8">',
    '<script>',
    '(async function(){',
    'var p=new URLSearchParams(location.search);',
    'var u=p.get("url")||"";',
    'if(!u){location.replace("about:blank");return;}',
    `var r=await fetch(${JSON.stringify(api)}+"?key="+encodeURIComponent(${JSON.stringify(key)})+"&url="+encodeURIComponent(u),{cache:"no-store"});`,
    'var j=await r.json().catch(function(){return null;});',
    'if(j&&j.code===0&&j.data&&j.data.target){location.replace(j.data.target);return;}',
    'location.replace("about:blank");',
    '})();',
    '</script>',
    '</head>',
    '<body></body>',
    '</html>',
    '',
  ].join('\n');
}

function buildPhpSnippet(apiKey) {
  const key = String(apiKey || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const api = `${PUBLIC_ORIGIN}/api/jump/resolve`;
  return [
    '<?php',
    `$key='${key}';`,
    `$api='${api}';`,
    '$url=isset($_GET["url"])?$_GET["url"]:"";',
    'if($url===""){header("Location: about:blank");exit;}',
    '$q=http_build_query(array("key"=>$key,"url"=>$url));',
    '$ctx=stream_context_create(array("http"=>array("timeout"=>20,"ignore_errors"=>true,"header"=>"Accept: application/json\\r\\n")));',
    '$raw=@file_get_contents($api."?".$q,false,$ctx);',
    '$data=json_decode($raw,true);',
    '$target=(is_array($data)&&isset($data["data"]["target"]))?$data["data"]["target"]:"";',
    'if(is_string($target)&&preg_match("#^https://[a-z0-9.-]+#i",$target)){header("Location: ".$target,true,302);exit;}',
    'header("Location: about:blank");',
    'exit;',
    '',
  ].join('\n');
}

function buildAiDeployText(apiKey) {
  return [
    '请帮我在当前平台部署一个通用跳转落地页，要求如下：',
    '1. 在网站根目录创建 index.html 或 index.php，二选一即可。',
    '2. 页面打开后立刻根据地址栏参数 ?url= 跳转，不要显示任何标题、文案、按钮、倒计时或加载动画，页面 body 保持空白。',
    '3. 先读取 query 参数 url；如果没有 url，直接跳到 about:blank。',
    '4. 带着这个 url 和密钥请求我方接口，拿到返回里的 data.target 后，立刻 location 跳转到 data.target。',
    `5. 接口地址：${PUBLIC_ORIGIN}/api/jump/resolve`,
    `6. 密钥：${apiKey}`,
    '7. 请求示例：GET ' + PUBLIC_ORIGIN + '/api/jump/resolve?key=密钥&url=' + encodeURIComponent('https://zdc.intl-fanya.com/api/xxxxxxxxxxxx'),
    '8. 成功时接口返回 JSON：{"code":0,"data":{"target":"https://xxx"}}，只允许跳转到返回的 target，不要跳到用户随便传的其他网址。',
    '9. 失败或非 0 时跳到 about:blank。',
    '10. 代码里不要写任何注释。',
    '11. 部署完成后把可访问的根地址（例如 https://你的部署域名.com）发给我，我会把它入库到后台（可选外部跳转页）。域名池客服对话链接本身已改为 https://zwfw.shaanxi.gov.cn/capi/auth/logout?redirectUrl=URL编码(https://API二级域名/api/客服随机码) ，其中 API 二级域名来自后台 7 条共用未拦截 API 域名，客服随机码用于对应到具体客服。',
    '12. 请直接给出可保存上线的完整文件内容。',
  ].join('\n');
}

async function getDocs() {
  const apiKey = await getApiKey();
  const hosts = await listHosts();
  const active = hosts.find((h) => h.usable) || null;
  const apiDomains = await listApiHosts();
  const agentCodes = await listAgentCodes();
  return {
    apiBase: `${PUBLIC_ORIGIN}/api/jump/resolve`,
    apiKey,
    html: buildHtmlSnippet(apiKey),
    php: buildPhpSnippet(apiKey),
    aiDeployText: buildAiDeployText(apiKey),
    activeJumpHost: active,
    hosts,
    apiDomains,
    agentCodes,
    note:
      '域名池客服对话链接固定包装为 https://zwfw.shaanxi.gov.cn/capi/auth/logout?redirectUrl= + URL编码后的 https://API二级域名/api/客服随机码。系统按入库顺序选用第一条未拦截且 HTTPS 就绪的共用 API 二级域名；若当前 API 被微信拦截，自动改用其余未拦截 API。访问 API 跳转后 302 到该客服当前未拦截站点。被拦截的 API 域名不会进入对话链接；API 域名也不会作为客服站点分配。',
  };
}

async function provisionApiDns() {
  await ensureSchema();
  const token = await readCfToken();
  const { rows } = await pool.query(`SELECT * FROM jump_api_domains ORDER BY id`);
  const out = [];
  for (const row of rows) {
    if (!row.zone_id || !row.api_host) {
      out.push({ apiHost: row.api_host, ok: false, error: 'missing zone or host' });
      continue;
    }
    try {
      const dns = await cloudflare.upsertAddressRecord({
        token,
        zoneId: row.zone_id,
        name: row.api_host,
        content: VISITOR_IP,
      });
      await pool.query(
        `UPDATE jump_api_domains
            SET dns_record_id = $2,
                dns_created = $3,
                updated_at = NOW()
          WHERE id = $1`,
        [row.id, String(dns.id || ''), dns.created === true]
      );
      out.push({
        apiHost: row.api_host,
        ok: true,
        id: dns.id,
        created: !!dns.created,
        changed: !!dns.changed,
      });
    } catch (err) {
      out.push({
        apiHost: row.api_host,
        ok: false,
        error: String((err && err.message) || err).slice(0, 300),
      });
    }
  }
  return out;
}

async function listApiHostsForCerts() {
  await ensureSchema();
  const { rows } = await pool.query(
    `SELECT api_host
       FROM jump_api_domains
      WHERE status = 'enabled' AND api_host <> ''
      ORDER BY id`
  );
  return rows.map((row) => String(row.api_host).toLowerCase());
}

async function maintenanceHostsOnce() {
  if (hostCheckRunning) return { skipped: true };
  hostCheckRunning = true;
  try {
    const hosts = await recheckAllHosts();
    const apis = await recheckAllApiDomains();
    return { checkedHosts: hosts.length, checkedApis: apis.length };
  } finally {
    hostCheckRunning = false;
  }
}

function startHostMaintenance() {
  if (hostCheckTimer) return;
  const tick = async () => {
    try {
      await maintenanceHostsOnce();
    } catch (err) {
      console.error('[jump] host check', err && err.message);
    }
  };
  setTimeout(tick, 45 * 1000).unref();
  hostCheckTimer = setInterval(tick, 60 * 1000);
  if (hostCheckTimer.unref) hostCheckTimer.unref();
  console.log('[jump] deploy/api-host wechat check started, interval=60000ms');
}

module.exports = {
  ensureSchema,
  getApiKey,
  regenerateApiKey,
  assertApiKey,
  listHosts,
  addHost,
  removeHost,
  setHostStatus,
  recheckHost,
  recheckAllHosts,
  pickUsableJumpHost,
  wrapPoolChatUrl,
  wrapAgentPoolUrl,
  buildAgentJumpUrl,
  resolveTarget,
  resolveByAgentCode,
  getDocs,
  buildHtmlSnippet,
  buildPhpSnippet,
  buildAiDeployText,
  startHostMaintenance,
  maintenanceHostsOnce,
  wrapWithBase,
  parsePoolUrl,
  parseJumpUrl,
  listApiHosts,
  listApiApexes,
  listApiHostsForCerts,
  listAgentCodes,
  getOrCreateAgentCode,
  isApiHost,
  pickUsableApiHost,
  provisionApiDns,
  setTokenReader,
  markApiHttps,
  recheckAllApiDomains,
  API_SEED,
};
