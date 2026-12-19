const crypto = require('crypto');
const { pool } = require('../db/pool');
const netlify = require('./netlify');
const { slug } = require('../db/migrate');
const { PUBLIC_ORIGIN, chatUrl, withAgentDomain } = require('./cs');
const qwen = require('./qwen');
const qwenDeploy = require('./qwen-deploy');
const qwenApp = require('./qwen-app');
const QRCode = require('qrcode');
const { isOpenPlatform } = require('./platform-access');

const PLATFORMS = ['netlify'];
const PLATFORM_NAMES = { netlify: 'Netlify' };
const QR_TTL_MS = 5 * 60 * 1000;

function isPlatform(value) {
  return PLATFORMS.includes(value);
}

function publicOrigin() {
  return String(PUBLIC_ORIGIN || 'https://hzx188.cc').replace(/\/$/, '');
}

function embedUrl(publicId) {
  return `${publicOrigin()}/api/deploy/go/${publicId}`;
}

function bindUrl(ticket) {
  return `${publicOrigin()}/api/deploy/bind/${ticket}`;
}

function publicPlatform(row) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    status: row.status,
    hasSecret: Boolean(row.app_secret),
    updatedAt: row.updated_at,
  };
}

function publicGrant(row) {
  return {
    platform: row.platform,
    name: PLATFORM_NAMES[row.platform] || row.platform,
    grantedAt: row.created_at,
  };
}

function publicAccount(row, { granted = true } = {}) {
  const usable = granted && row.status === 'enabled';
  return {
    id: row.id,
    platform: row.platform,
    platformName: PLATFORM_NAMES[row.platform] || row.platform,
    displayName: row.display_name || row.account_name || '',
    accountName: row.account_name || '',
    accountId: row.account_id || '',
    status: granted ? row.status : 'revoked',
    usable,
    lastBoundAt: row.last_bound_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function publicSession(row) {
  return {
    id: row.id,
    platform: row.platform,
    platformName: PLATFORM_NAMES[row.platform] || row.platform,
    ticket: row.ticket,
    status: row.status,
    qrContent: row.qr_content || '',
    bindUrl: bindUrl(row.ticket),
    qrExpiresAt: row.qr_refreshed_at ? null : null,
    lastError: row.last_error || '',
    expiresAt: row.expires_at,
    accountId: row.account_id || null,
    createdAt: row.created_at,
  };
}

function publicLink(row, { granted = true } = {}) {
  const usable = granted && row.status === 'published' && row.account_status === 'enabled';
  return {
    id: row.id,
    platform: row.platform,
    platformName: PLATFORM_NAMES[row.platform] || row.platform,
    title: row.title || '',
    hostedAccountId: row.hosted_account_id,
    accountName: row.account_display || row.account_name || '',
    ownerType: row.owner_type,
    ownerId: row.owner_id,
    ownerName: row.owner_name || '',
    chatSlug: row.chat_slug,
    chatUrl: row.chat_url,
    publicId: row.public_id,
    embedUrl: row.embed_url || embedUrl(row.public_id),
    qwenShareUrl: row.qwen_share_url || '',
    netlifyUrl: row.netlify_url || '',
    qwenSessionUrl: row.qwen_session_id ? `https://www.qianwen.com/chat/${row.qwen_session_id}` : '',
    publishStatus: row.publish_status || 'idle',
    publishError: row.publish_error || '',
    publishedToPlatformAt: row.published_to_platform_at || null,
    status: granted ? row.status : 'revoked',
    usable,
    publishedAt: row.published_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function listPlatforms() {
  const { rows } = await pool.query(
    `SELECT * FROM deploy_platforms ORDER BY id`
  );
  return rows;
}

async function getPlatform(code) {
  const { rows } = await pool.query(
    `SELECT * FROM deploy_platforms WHERE code = $1`,
    [code]
  );
  return rows[0] || null;
}

async function updatePlatform(code, patch) {
  const current = await getPlatform(code);
  if (!current) return { error: 404, message: '接口不存在' };
  const fields = [];
  const params = [];
  if (patch.name !== undefined) {
    if (typeof patch.name !== 'string' || !patch.name.trim() || patch.name.trim().length > 32) {
      return { error: 400, message: '名称需为不超过 32 字的文本' };
    }
    params.push(patch.name.trim());
    fields.push(`name = $${params.length}`);
  }
  if (patch.status !== undefined) {
    if (!['enabled', 'disabled'].includes(patch.status)) {
      return { error: 400, message: '状态不正确' };
    }
    params.push(patch.status);
    fields.push(`status = $${params.length}`);
  }
  if (patch.appSecret !== undefined) {
    params.push(String(patch.appSecret).slice(0, 500));
    fields.push(`app_secret = $${params.length}`);
  }
  if (patch.extra !== undefined) {
    params.push(JSON.stringify(patch.extra));
    fields.push(`extra = $${params.length}::jsonb`);
  }
  if (!fields.length) return { row: current };
  params.push(code);
  const { rows } = await pool.query(
    `UPDATE deploy_platforms
        SET ${fields.join(', ')}, updated_at = NOW()
      WHERE code = $${params.length}
      RETURNING *`,
    params
  );
  return { row: rows[0] };
}

async function grantsForTeams(teamIds) {
  if (!teamIds.length) return new Map();
  const { rows } = await pool.query(
    `SELECT * FROM team_platform_grants
      WHERE team_id = ANY($1::int[])
      ORDER BY platform`,
    [teamIds]
  );
  const map = new Map();
  for (const row of rows) {
    const list = map.get(row.team_id) || [];
    list.push(row);
    map.set(row.team_id, list);
  }
  return map;
}

async function listTeamGrants(teamId) {
  const { rows } = await pool.query(
    `SELECT g.*, p.name AS platform_name, p.status AS platform_status
       FROM team_platform_grants g
       JOIN deploy_platforms p ON p.code = g.platform
      WHERE g.team_id = $1
      ORDER BY g.platform`,
    [teamId]
  );
  return rows;
}

/** 接口是否可用。只看接口记录是否启用，不再查 team_platform_grants。 */
async function hasGrant(_teamId, platform) {
  const row = await getPlatform(platform);
  return isOpenPlatform(row);
}

async function grantedPlatformSet() {
  const rows = await listPlatforms();
  const set = new Set();
  for (const row of rows) {
    if (isOpenPlatform(row)) set.add(row.code);
  }
  return set;
}

/** 写入历史授权表。当前没有任何路由调用，访问控制也不再读取这些行。 */
async function replaceTeamGrants(teamId, platforms, grantedBy) {
  const unique = [...new Set((platforms || []).filter((item) => isPlatform(item)))];
  if ((platforms || []).some((item) => !isPlatform(item))) {
    return { error: 400, message: '接口类型不正确' };
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const team = await client.query(
      `SELECT id FROM users WHERE id = $1 AND role = 'user'`,
      [teamId]
    );
    if (!team.rows[0]) {
      await client.query('ROLLBACK');
      return { error: 404, message: '用户不存在' };
    }
    await client.query(`DELETE FROM team_platform_grants WHERE team_id = $1`, [teamId]);
    for (const platform of unique) {
      await client.query(
        `INSERT INTO team_platform_grants (team_id, platform, granted_by)
         VALUES ($1, $2, $3)`,
        [teamId, platform, grantedBy || null]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
  return { rows: await listTeamGrants(teamId) };
}

async function requireTeamGrant(teamId, platform) {
  if (!isPlatform(platform)) return { error: 400, message: '接口类型不正确' };
  const ok = await hasGrant(teamId, platform);
  if (!ok) return { error: 403, message: '该接口已停用' };
  return { ok: true };
}

async function listAccounts(teamId) {
  const granted = await grantedPlatformSet(teamId);
  const { rows } = await pool.query(
    `SELECT * FROM hosted_accounts
      WHERE team_id = $1
      ORDER BY created_at DESC`,
    [teamId]
  );
  return rows.map((row) => publicAccount(row, { granted: granted.has(row.platform) }));
}

async function getAccount(teamId, id) {
  const { rows } = await pool.query(
    `SELECT * FROM hosted_accounts WHERE id = $1 AND team_id = $2`,
    [id, teamId]
  );
  return rows[0] || null;
}

async function expireSessions() {
  const { rows } = await pool.query(
    `UPDATE hosted_account_sessions
        SET status = 'expired', updated_at = NOW()
      WHERE status IN ('pending', 'scanned')
        AND expires_at <= NOW()
      RETURNING ticket`
  );
  for (const r of rows) await qwen.close(r.ticket).catch(() => {});
}

async function createQrSession(teamId, platform, actor) {
  const grant = await requireTeamGrant(teamId, platform);
  if (grant.error) return grant;
  await expireSessions();

  // 同一团队同一平台只保留一个活跃扫码会话，避免浏览器上下文堆积把机器拖死
  const stale = await pool.query(
    `UPDATE hosted_account_sessions
        SET status = 'expired', updated_at = NOW()
      WHERE team_id = $1 AND platform = $2 AND status IN ('pending', 'scanned')
      RETURNING ticket`,
    [teamId, platform]
  );
  for (const r of stale.rows) await qwen.close(r.ticket).catch(() => {});

  const ticket = crypto.randomBytes(24).toString('base64url');
  const { rows } = await pool.query(
    `INSERT INTO hosted_account_sessions (
       team_id, platform, ticket, status, created_by_type, created_by_id, expires_at
     ) VALUES ($1, $2, $3, 'pending', $4, $5, NOW() + INTERVAL '10 minutes')
     RETURNING *`,
    [teamId, platform, ticket, actor.actorType, actor.actorId]
  );
  const row = rows[0];

  // 千问走真实扫码：起一个独立浏览器会话，向平台申请登录二维码
  if (platform === 'qwen') {
    const attach = async () => {
      const session = await qwen.openSession(ticket);
      await pool.query(
        `UPDATE hosted_account_sessions
            SET qr_content = $1, qr_request_id = $2, qr_refreshed_at = NOW(),
                last_error = '', updated_at = NOW()
          WHERE id = $3`,
        [session.qrContent, session.requestId, row.id]
      );
      return session;
    };

    try {
      // 10 秒内出码就同步返回；超时转后台继续，前端轮询补码（前端 axios 15s 超时）
      await Promise.race([
        attach(),
        new Promise((_, reject) =>
          setTimeout(() => reject(Object.assign(new Error('TIMEOUT'), { code: 'TIMEOUT' })), 10000)
        ),
      ]);
      const fresh = await pool.query(`SELECT * FROM hosted_account_sessions WHERE id = $1`, [row.id]);
      return { row: fresh.rows[0] || row };
    } catch (err) {
      if (err && err.code === 'TIMEOUT') {
        attach().catch((e) => {
          console.error('[deploy] async qwen open failed:', e && e.message);
          pool
            .query(
              `UPDATE hosted_account_sessions SET last_error = $1, updated_at = NOW() WHERE id = $2`,
              [String((e && e.message) || e).slice(0, 250), row.id]
            )
            .catch(() => {});
        });
        return { row };
      }
      console.error('[deploy] qwen openSession failed:', err && err.message);
      const failed = await pool.query(
        `UPDATE hosted_account_sessions
            SET last_error = $1, updated_at = NOW()
          WHERE id = $2
          RETURNING *`,
        [String((err && err.message) || err).slice(0, 250), row.id]
      );
      await qwen.close(ticket).catch(() => {});
      return {
        row: failed.rows[0] || row,
        error: 503,
        message: '千问登录服务暂不可用：' + String((err && err.message) || err).slice(0, 120),
      };
    }
  }

  return { row };
}

/**
 * 推进千问扫码会话：刷新二维码 / 标记已扫码 / 完成托管。
 * 由前端轮询和后台心跳共同驱动，幂等。
 */
async function syncQwenSession(row, { revive = true } = {}) {
  if (!row || row.platform !== 'qwen') return row;
  if (!['pending', 'scanned'].includes(row.status)) return row;

  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    await qwen.close(row.ticket).catch(() => {});
    const { rows } = await pool.query(
      `UPDATE hosted_account_sessions
          SET status = 'expired', updated_at = NOW()
        WHERE id = $1 AND status IN ('pending', 'scanned')
        RETURNING *`,
      [row.id]
    );
    return rows[0] || row;
  }

  // 浏览器会话不在（首次启动失败 / 被回收）→ 重新拉起
  if (!qwen.has(row.ticket)) {
    if (!revive) return row;
    try {
      const session = await qwen.openSession(row.ticket);
      const { rows } = await pool.query(
        `UPDATE hosted_account_sessions
            SET qr_content = $1, qr_request_id = $2, qr_refreshed_at = NOW(),
                last_error = '', updated_at = NOW()
          WHERE id = $3
          RETURNING *`,
        [session.qrContent, session.requestId, row.id]
      );
      return rows[0] || row;
    } catch (err) {
      await pool.query(
        `UPDATE hosted_account_sessions SET last_error = $1, updated_at = NOW() WHERE id = $2`,
        [String((err && err.message) || err).slice(0, 250), row.id]
      );
      return row;
    }
  }

  let result;
  try {
    result = await qwen.sync(row.ticket);
  } catch (err) {
    console.error('[deploy] qwen sync failed:', err && err.message);
    return row;
  }
  if (!result) return row;

  const status = result.status;

  if (status === 'CONFIRMED' || status === 'SUCCESS' || status === 'SCANNED_CONFIRMED') {
    return completeQwenLogin(row);
  }

  const patch = {};
  if (result.qrContent && result.qrContent !== row.qr_content) {
    patch.qr_content = result.qrContent;
    patch.qr_refreshed_at = new Date();
  }
  if (status === 'SCANNED' && row.status === 'pending') {
    patch.status = 'scanned';
  }

  const keys = Object.keys(patch);
  if (!keys.length) return row;

  const sets = keys.map((k, i) => `${k} = $${i + 1}`).join(', ');
  const params = keys.map((k) => patch[k]);
  params.push(row.id);
  const { rows } = await pool.query(
    `UPDATE hosted_account_sessions SET ${sets}, updated_at = NOW() WHERE id = $${params.length} RETURNING *`,
    params
  );
  return rows[0] || row;
}

/**
 * 后台心跳：没人轮询前端也能推进扫码状态（用户关掉页面后扫码确认依然能完成托管）。
 * 只同步已有浏览器会话，不主动拉起，避免上下文堆积。
 */
let syncTimer = null;
function startSessionSync(intervalMs = 2000) {
  if (syncTimer) return;
  syncTimer = setInterval(async () => {
    try {
      const info = qwen.stats();
      if (!info.live) return;
      const { rows } = await pool.query(
        `SELECT * FROM hosted_account_sessions
          WHERE platform = 'qwen'
            AND status IN ('pending', 'scanned')
          ORDER BY id DESC
          LIMIT 4`
      );
      for (const row of rows) {
        if (!qwen.has(row.ticket)) continue;
        await syncQwenSession(row, { revive: false }).catch((err) => {
          console.error('[deploy] heartbeat sync failed:', err && err.message);
        });
      }
    } catch (err) {
      console.error('[deploy] heartbeat error:', err && err.message);
    }
  }, intervalMs);
  if (syncTimer.unref) syncTimer.unref();
  console.log('[deploy] qwen session heartbeat started');
}

async function completeQwenLogin(row) {
  // 先把会话落成 confirmed 并建账号；凭证/昵称后台异步补，避免前端 15s 轮询超时
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query(
      `SELECT * FROM hosted_account_sessions WHERE id = $1 FOR UPDATE`,
      [row.id]
    );
    const current = locked.rows[0];
    if (!current || !['pending', 'scanned'].includes(current.status)) {
      await client.query('ROLLBACK');
      return current || row;
    }
    const placeholder = `千问账号-${current.id}`;
    const inserted = await client.query(
      `INSERT INTO hosted_accounts (
         team_id, platform, display_name, account_id, account_name, status,
         credentials, created_by_type, created_by_id, last_bound_at
       ) VALUES ($1, $2, $3, '', $3, 'enabled', '', $4, $5, NOW())
       RETURNING *`,
      [current.team_id, current.platform, placeholder, current.created_by_type, current.created_by_id]
    );
    const updated = await client.query(
      `UPDATE hosted_account_sessions
          SET status = 'confirmed', account_id = $1, display_name = $2,
              account_name = $2, qr_content = '', last_error = '', updated_at = NOW()
        WHERE id = $3
        RETURNING *`,
      [inserted.rows[0].id, placeholder, current.id]
    );
    await client.query('COMMIT');

    enrichQwenAccount(row.ticket, inserted.rows[0].id, current.id).catch((err) =>
      console.error('[deploy] enrich failed:', err && err.message)
    );
    return updated.rows[0];
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {
      /* ignore */
    }
    throw err;
  } finally {
    client.release();
  }
}

/** 扫码成功后补齐真实账号信息与登录态（cookies + localStorage） */
async function enrichQwenAccount(ticket, accountRowId, sessionId) {
  let collected = null;
  try {
    collected = await qwen.collect(ticket);
  } catch (err) {
    console.error('[deploy] qwen collect failed:', err && err.message);
  }

  if (collected) {
    const account = collected.account || {};
    const credentials = JSON.stringify(collected.credentials);
    const accountName =
      (account.name || account.nickname || '').slice(0, 128) || `千问账号-${sessionId}`;
    const accountIdStr = String(account.id || '').slice(0, 128);
    const displayName = (account.nickname || accountName).slice(0, 64);
    try {
      await pool.query(
        `UPDATE hosted_accounts
            SET display_name = $1, account_id = $2, account_name = $3,
                credentials = $4, last_bound_at = NOW(), updated_at = NOW()
          WHERE id = $5`,
        [displayName, accountIdStr, accountName, credentials, accountRowId]
      );
      await pool.query(
        `UPDATE hosted_account_sessions
            SET display_name = $1, account_name = $2, login_account = $3,
                credentials = $4, updated_at = NOW()
          WHERE id = $5`,
        [displayName, accountName, accountIdStr, credentials, sessionId]
      );
      console.log(
        `[deploy] account enriched id=${accountRowId} name=${accountName} cookies=${collected.cookieCount || 0} bytes=${credentials.length}`
      );
    } catch (err) {
      console.error('[deploy] enrich write failed:', err && err.message);
    }
  }

  await qwen.close(ticket).catch(() => {});
}


async function getSessionForTeam(teamId, idOrTicket) {
  await expireSessions();
  const isId = Number.isInteger(Number(idOrTicket)) && String(Number(idOrTicket)) === String(idOrTicket);
  const { rows } = await pool.query(
    isId
      ? `SELECT * FROM hosted_account_sessions WHERE team_id = $1 AND id = $2`
      : `SELECT * FROM hosted_account_sessions WHERE team_id = $1 AND ticket = $2`,
    [teamId, isId ? Number(idOrTicket) : idOrTicket]
  );
  return rows[0] || null;
}

async function getSessionByTicket(ticket) {
  await expireSessions();
  const { rows } = await pool.query(
    `SELECT * FROM hosted_account_sessions WHERE ticket = $1`,
    [ticket]
  );
  return rows[0] || null;
}

function sessionPublicView(row) {
  const expired = row.status === 'expired' || (row.expires_at && new Date(row.expires_at).getTime() <= Date.now());
  const status = expired && (row.status === 'pending' || row.status === 'scanned') ? 'expired' : row.status;
  return {
    platform: row.platform,
    platformName: PLATFORM_NAMES[row.platform] || row.platform,
    status,
    qrContent: row.qr_content || '',
    bindUrl: bindUrl(row.ticket),
    accountName: row.account_name || '',
    lastError: row.last_error || '',
    expiresAt: row.expires_at,
  };
}

async function markSessionScanned(ticket) {
  const row = await getSessionByTicket(ticket);
  if (!row) return { error: 404, message: '二维码无效或已过期' };
  if (row.status === 'confirmed') return { row };
  if (row.status !== 'pending' && row.status !== 'scanned') {
    return { error: 400, message: '二维码已失效' };
  }
  const { rows } = await pool.query(
    `UPDATE hosted_account_sessions
        SET status = 'scanned', updated_at = NOW()
      WHERE id = $1 AND status IN ('pending', 'scanned')
      RETURNING *`,
    [row.id]
  );
  return { row: rows[0] || row };
}

async function confirmSession(ticket, input) {
  const row = await getSessionByTicket(ticket);
  if (!row) return { error: 404, message: '二维码无效或已过期' };
  if (row.status === 'confirmed' && row.account_id) {
    const account = await getAccount(row.team_id, row.account_id);
    return { row, account };
  }
  if (!['pending', 'scanned'].includes(row.status)) {
    return { error: 400, message: '二维码已失效' };
  }
  const grant = await requireTeamGrant(row.team_id, row.platform);
  if (grant.error) return grant;

  const accountName = typeof input.accountName === 'string' ? input.accountName.trim() : '';
  const displayName = typeof input.displayName === 'string' ? input.displayName.trim() : accountName;
  const accountId = typeof input.accountId === 'string' ? input.accountId.trim() : '';
  if (!accountName || accountName.length > 128) {
    return { error: 400, message: '请填写不超过 128 字的账号名称' };
  }
  if (displayName.length > 64) {
    return { error: 400, message: '备注名需不超过 64 字' };
  }
  if (accountId.length > 128) {
    return { error: 400, message: '账号 ID 不正确' };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query(
      `SELECT * FROM hosted_account_sessions WHERE id = $1 FOR UPDATE`,
      [row.id]
    );
    const current = locked.rows[0];
    if (!current || !['pending', 'scanned'].includes(current.status)) {
      await client.query('ROLLBACK');
      return { error: 400, message: '二维码已失效' };
    }
    const inserted = await client.query(
      `INSERT INTO hosted_accounts (
         team_id, platform, display_name, account_id, account_name, status,
         created_by_type, created_by_id, last_bound_at
       ) VALUES ($1, $2, $3, $4, $5, 'enabled', $6, $7, NOW())
       RETURNING *`,
      [
        current.team_id,
        current.platform,
        displayName || accountName,
        accountId,
        accountName,
        current.created_by_type,
        current.created_by_id,
      ]
    );
    const account = inserted.rows[0];
    const updated = await client.query(
      `UPDATE hosted_account_sessions
          SET status = 'confirmed', account_id = $1, display_name = $2, account_name = $3, updated_at = NOW()
        WHERE id = $4
        RETURNING *`,
      [account.id, displayName || accountName, accountName, current.id]
    );
    await client.query('COMMIT');
    return { row: updated.rows[0], account };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
}

async function cancelSession(teamId, id) {
  const { rows } = await pool.query(
    `UPDATE hosted_account_sessions
        SET status = 'cancelled', updated_at = NOW()
      WHERE id = $1 AND team_id = $2 AND status IN ('pending', 'scanned')
      RETURNING *`,
    [id, teamId]
  );
  const row = rows[0] || null;
  if (row) await qwen.close(row.ticket).catch(() => {});
  return row;
}

async function updateAccount(teamId, id, patch) {
  const current = await getAccount(teamId, id);
  if (!current) return { error: 404, message: '托管账号不存在' };
  const fields = [];
  const params = [];
  if (patch.displayName !== undefined) {
    if (typeof patch.displayName !== 'string' || patch.displayName.trim().length > 64) {
      return { error: 400, message: '备注名需不超过 64 字' };
    }
    params.push(patch.displayName.trim());
    fields.push(`display_name = $${params.length}`);
  }
  if (patch.status !== undefined) {
    if (!['enabled', 'disabled'].includes(patch.status)) {
      return { error: 400, message: '状态不正确' };
    }
    params.push(patch.status);
    fields.push(`status = $${params.length}`);
  }
  if (!fields.length) return { row: current };
  params.push(id, teamId);
  const { rows } = await pool.query(
    `UPDATE hosted_accounts
        SET ${fields.join(', ')}, updated_at = NOW()
      WHERE id = $${params.length - 1} AND team_id = $${params.length}
      RETURNING *`,
    params
  );
  return { row: rows[0] };
}

async function deleteAccount(teamId, id) {
  const { rows } = await pool.query(
    `DELETE FROM hosted_accounts WHERE id = $1 AND team_id = $2 RETURNING id`,
    [id, teamId]
  );
  return rows[0] || null;
}

async function resolveDeployTarget(teamId, input) {
  const ownerType = input.ownerType;
  const ownerId = Number(input.ownerId);
  if (ownerType === 'team') {
    const { rows } = await pool.query(
      `SELECT * FROM users WHERE id = $1 AND role = 'user'`,
      [teamId]
    );
    const user = rows[0];
    if (!user) return { error: 404, message: '团队不存在' };
    if (Number.isInteger(ownerId) && ownerId !== teamId) {
      return { error: 400, message: '只能部署本团队的对话链接' };
    }
    if (!user.chat_slug) return { error: 400, message: '该团队还没有客服对话链接' };
    return {
      ownerType: 'team',
      ownerId: user.id,
      ownerName: user.cs_nickname || user.username,
      chatSlug: user.chat_slug,
      chatUrl: chatUrl(user.chat_slug),
    };
  }
  if (ownerType === 'agent') {
    if (!Number.isInteger(ownerId)) return { error: 400, message: '请选择客服' };
    const { rows } = await pool.query(
      `SELECT * FROM agents WHERE id = $1 AND team_id = $2`,
      [ownerId, teamId]
    );
    const agent = rows[0];
    if (!agent) return { error: 404, message: '客服不存在' };
    if (!agent.chat_slug) return { error: 400, message: '该客服还没有对话链接' };
    const resolved = await withAgentDomain(agent);
    return {
      ownerType: 'agent',
      ownerId: agent.id,
      ownerName: agent.name || agent.cs_nickname || agent.username,
      chatSlug: agent.chat_slug,
      chatUrl: chatUrl(agent.chat_slug, resolved && resolved.chat_domain),
    };
  }
  return { error: 400, message: '请选择要部署的对话链接' };
}

async function listDeployTargets(teamId) {
  const teamRes = await pool.query(
    `SELECT * FROM users WHERE id = $1 AND role = 'user'`,
    [teamId]
  );
  const team = teamRes.rows[0];
  const list = [];
  if (team && team.chat_slug) {
    list.push({
      ownerType: 'team',
      ownerId: team.id,
      ownerName: team.cs_nickname || team.username,
      chatSlug: team.chat_slug,
      chatUrl: chatUrl(team.chat_slug),
    });
  }
  const agentRes = await pool.query(
    `SELECT * FROM agents WHERE team_id = $1 AND status = 'enabled' ORDER BY id`,
    [teamId]
  );
  for (const agent of agentRes.rows) {
    if (!agent.chat_slug) continue;
    const resolved = await withAgentDomain(agent);
    list.push({
      ownerType: 'agent',
      ownerId: agent.id,
      ownerName: agent.name || agent.cs_nickname || agent.username,
      chatSlug: agent.chat_slug,
      chatUrl: chatUrl(agent.chat_slug, resolved && resolved.chat_domain),
    });
  }
  return list;
}

async function attachLinkExtras(rows, teamId) {
  if (!rows.length) return [];
  const granted = await grantedPlatformSet(teamId);
  const accountIds = [...new Set(rows.map((row) => row.hosted_account_id))];
  const accounts = await pool.query(
    `SELECT id, display_name, account_name, status FROM hosted_accounts WHERE id = ANY($1::int[])`,
    [accountIds]
  );
  const accountMap = new Map(accounts.rows.map((row) => [row.id, row]));
  const teamIds = rows.filter((row) => row.owner_type === 'team').map((row) => row.owner_id);
  const agentIds = rows.filter((row) => row.owner_type === 'agent').map((row) => row.owner_id);
  const names = new Map();
  if (teamIds.length) {
    const res = await pool.query(
      `SELECT id, username, cs_nickname FROM users WHERE id = ANY($1::int[])`,
      [teamIds]
    );
    for (const row of res.rows) names.set(`team:${row.id}`, row.cs_nickname || row.username);
  }
  if (agentIds.length) {
    const res = await pool.query(
      `SELECT id, name, cs_nickname, username FROM agents WHERE id = ANY($1::int[])`,
      [agentIds]
    );
    for (const row of res.rows) names.set(`agent:${row.id}`, row.name || row.cs_nickname || row.username);
  }
  return rows.map((row) => {
    const account = accountMap.get(row.hosted_account_id) || {};
    return publicLink(
      {
        ...row,
        account_display: account.display_name || '',
        account_name: account.account_name || '',
        account_status: account.status || 'disabled',
        owner_name: names.get(`${row.owner_type}:${row.owner_id}`) || '',
      },
      { granted: granted.has(row.platform) }
    );
  });
}

async function listLinks(teamId) {
  const { rows } = await pool.query(
    `SELECT * FROM deploy_links WHERE team_id = $1 ORDER BY created_at DESC`,
    [teamId]
  );
  return attachLinkExtras(rows, teamId);
}

/**
 * 把一条部署链接推到千问，生成千问侧分享链接。
 * 后台「部署链接」一旦创建就会自动调用，不需要人工再去千问操作。
 */
async function publishLinkToQwen(linkId) {
  const { rows } = await pool.query(
    `SELECT l.*, a.credentials, a.status AS account_status
       FROM deploy_links l
       JOIN hosted_accounts a ON a.id = l.hosted_account_id
      WHERE l.id = $1`,
    [linkId]
  );
  const row = rows[0];
  if (!row) throw new Error('部署链接不存在');
  if (row.account_status !== 'enabled') throw new Error('托管账号已停用');
  if (!row.credentials) throw new Error('托管账号缺少登录态，请重新扫码托管');

  await pool.query(
    `UPDATE deploy_links SET publish_status='publishing', publish_error='', updated_at=NOW() WHERE id=$1`,
    [linkId]
  );

  try {
    const slug = row.chat_slug || '';
    if (!slug) throw new Error('部署链接缺少客服标识');
    const result = await qwenApp.buildApp(row.credentials, { slug });
    await pool.query(
      `UPDATE deploy_links
          SET qwen_share_url=$1, qwen_share_id=$2, qwen_session_id=$3,
              publish_status='published', publish_error='',
              published_to_platform_at=NOW(), updated_at=NOW()
        WHERE id=$4`,
      [result.previewUrl, result.artifactId || '', result.taskId || '', linkId]
    );
    console.log('[deploy] app published link=' + linkId + ' ' + result.previewUrl);
    return { shareUrl: result.previewUrl, shareId: result.artifactId, sessionId: result.taskId };
  } catch (err) {
    await pool
      .query(
        `UPDATE deploy_links SET publish_status='failed', publish_error=$1, updated_at=NOW() WHERE id=$2`,
        [String((err && err.message) || err).slice(0, 250), linkId]
      )
      .catch(() => {});
    throw err;
  }
}

async function publishLinkToNetlify(linkId, options = {}) {
  const { rows } = await pool.query(`SELECT * FROM deploy_links WHERE id = $1`, [linkId]);
  const row = rows[0];
  if (!row) throw new Error('部署链接不存在');

  const platform = await getPlatform('netlify');
  if (!platform) throw new Error('Netlify 平台未配置');
  if (platform.status !== 'enabled') throw new Error('Netlify 平台已停用');
  const token = platform.app_secret || '';
  if (!token) throw new Error('未配置 Netlify Token，请先在后台填写');

  await pool.query(
    `UPDATE deploy_links SET publish_status='publishing', publish_error='', updated_at=NOW() WHERE id=$1`,
    [linkId]
  );

  try {
    // mode='new' 强制建新站点；默认复用已有站点（URL 不变，只更新内容）
    const reuseSiteId = options.mode === 'new' ? '' : row.netlify_site_id || '';
    // 站点名只要 6 位随机字符，不带前缀
    let siteName = '';
    if (!reuseSiteId) siteName = netlify.randomSiteName();
    const result = await netlify.deploySite({
      token,
      chatUrl: row.chat_url,
      title: row.title || '在线咨询',
      siteId: reuseSiteId,
      siteName,
    });
    await pool.query(
      `UPDATE deploy_links
          SET netlify_site_id=$1, netlify_url=$2,
              publish_status='published', publish_error='',
              published_to_platform_at=NOW(), updated_at=NOW()
        WHERE id=$3`,
      [result.siteId, result.url, linkId]
    );
    console.log('[deploy] netlify published link=' + linkId + ' ' + result.url);
    return { url: result.url, siteId: result.siteId };
  } catch (err) {
    await pool
      .query(
        `UPDATE deploy_links SET publish_status='failed', publish_error=$1, updated_at=NOW() WHERE id=$2`,
        [String((err && err.message) || err).slice(0, 250), linkId]
      )
      .catch(() => {});
    throw err;
  }
}

async function createLink(teamId, input, actor) {
  const hostedAccountId = Number(input.hostedAccountId);
  if (!Number.isInteger(hostedAccountId)) return { error: 400, message: '请选择托管账号' };
  const account = await getAccount(teamId, hostedAccountId);
  if (!account) return { error: 404, message: '托管账号不存在' };
  const grant = await requireTeamGrant(teamId, account.platform);
  if (grant.error) return grant;
  if (account.status !== 'enabled') return { error: 400, message: '该托管账号已停用' };
  const target = await resolveDeployTarget(teamId, input);
  if (target.error) return target;
  const title = typeof input.title === 'string' ? input.title.trim() : target.ownerName || '';
  if (title.length > 64) return { error: 400, message: '名称需不超过 64 字' };
  const publicId = slug();
  const { rows } = await pool.query(
    `INSERT INTO deploy_links (
       team_id, hosted_account_id, platform, title, owner_type, owner_id,
       chat_slug, chat_url, public_id, embed_url, status,
       created_by_type, created_by_id, published_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'published',$11,$12,NOW())
     RETURNING *`,
    [
      teamId,
      account.id,
      account.platform,
      title,
      target.ownerType,
      target.ownerId,
      target.chatSlug,
      target.chatUrl,
      publicId,
      embedUrl(publicId),
      actor.actorType,
      actor.actorId,
    ]
  );
  const [item] = await attachLinkExtras(rows, teamId);

  // 生成千问应用要 3~5 分钟，必须异步：接口先返回，前端刷新列表看结果
  if (account.platform === 'qwen') {
    publishLinkToQwen(rows[0].id).catch((err) => {
      console.error('[deploy] auto publish failed link=' + rows[0].id + ':', err && err.message);
    });
  }

  if (account.platform === 'netlify') {
    publishLinkToNetlify(rows[0].id).catch((err) => {
      console.error('[deploy] netlify publish failed link=' + rows[0].id + ':', err && err.message);
    });
  }

  return { row: item };
}

/** 把一条部署链接绑定到 Netlify 上已存在的站点（用于覆盖指定站点） */
async function bindNetlifySite(teamId, id, siteInput) {
  const raw = String(siteInput || '').trim();
  if (!raw) return { error: 400, message: '请填写站点地址或名称' };

  // https://xxx.netlify.app/ → xxx
  const name = raw
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/\.netlify\.app$/i, '')
    .trim();
  if (!name) return { error: 400, message: '站点名称无法识别' };

  const { rows } = await pool.query(
    `SELECT id, platform FROM deploy_links WHERE id = $1 AND team_id = $2`,
    [id, teamId]
  );
  if (!rows[0]) return { error: 404, message: '部署链接不存在' };
  if (rows[0].platform !== 'netlify') return { error: 400, message: '只有 Netlify 链接可以绑定站点' };

  const platform = await getPlatform('netlify');
  if (!platform || !platform.app_secret) return { error: 400, message: '未配置 Netlify Token' };

  let site;
  try {
    site = await netlify.findSite(platform.app_secret, name);
  } catch (e) {
    return { error: 400, message: '查询站点失败：' + e.message };
  }
  if (!site) return { error: 404, message: '没找到站点 ' + name };

  await pool.query(
    `UPDATE deploy_links SET netlify_site_id = $1, netlify_url = $2, updated_at = NOW() WHERE id = $3`,
    [site.id, site.ssl_url || site.url || '', id]
  );
  return { row: { siteId: site.id, url: site.ssl_url || site.url || '' } };
}

async function republishLink(teamId, id, mode) {
  const { rows } = await pool.query(
    `SELECT id, platform FROM deploy_links WHERE id = $1 AND team_id = $2`,
    [id, teamId]
  );
  const row = rows[0];
  if (!row) return { error: 404, message: '部署链接不存在' };
  if (row.platform !== 'netlify' && row.platform !== 'qwen') {
    return { error: 400, message: '该平台不支持重新部署' };
  }
  if (row.platform === 'netlify') {
    publishLinkToNetlify(id, { mode }).catch((err) => {
      console.error('[deploy] netlify republish failed link=' + id + ':', err && err.message);
    });
  } else {
    publishLinkToQwen(id).catch((err) => {
      console.error('[deploy] qwen republish failed link=' + id + ':', err && err.message);
    });
  }
  return { row: { id } };
}

async function updateLink(teamId, id, input) {
  const { rows: currentRows } = await pool.query(
    `SELECT * FROM deploy_links WHERE id = $1 AND team_id = $2`,
    [id, teamId]
  );
  const current = currentRows[0];
  if (!current) return { error: 404, message: '部署链接不存在' };
  const grant = await requireTeamGrant(teamId, current.platform);
  if (grant.error) return grant;
  const fields = [];
  const params = [];
  if (input.title !== undefined) {
    if (typeof input.title !== 'string' || input.title.trim().length > 64) {
      return { error: 400, message: '名称需不超过 64 字' };
    }
    params.push(input.title.trim());
    fields.push(`title = $${params.length}`);
  }
  if (input.status !== undefined) {
    if (!['published', 'disabled'].includes(input.status)) {
      return { error: 400, message: '状态不正确' };
    }
    params.push(input.status);
    fields.push(`status = $${params.length}`);
    if (input.status === 'published') fields.push('published_at = COALESCE(published_at, NOW())');
  }
  if (input.hostedAccountId !== undefined || input.ownerType !== undefined || input.ownerId !== undefined) {
    const hostedAccountId = input.hostedAccountId !== undefined ? Number(input.hostedAccountId) : current.hosted_account_id;
    const account = await getAccount(teamId, hostedAccountId);
    if (!account) return { error: 404, message: '托管账号不存在' };
    const accountGrant = await requireTeamGrant(teamId, account.platform);
    if (accountGrant.error) return accountGrant;
    if (account.status !== 'enabled') return { error: 400, message: '该托管账号已停用' };
    const target = await resolveDeployTarget(teamId, {
      ownerType: input.ownerType || current.owner_type,
      ownerId: input.ownerId !== undefined ? input.ownerId : current.owner_id,
    });
    if (target.error) return target;
    params.push(account.id);
    fields.push(`hosted_account_id = $${params.length}`);
    params.push(account.platform);
    fields.push(`platform = $${params.length}`);
    params.push(target.ownerType);
    fields.push(`owner_type = $${params.length}`);
    params.push(target.ownerId);
    fields.push(`owner_id = $${params.length}`);
    params.push(target.chatSlug);
    fields.push(`chat_slug = $${params.length}`);
    params.push(target.chatUrl);
    fields.push(`chat_url = $${params.length}`);
  }
  if (!fields.length) {
    const [item] = await attachLinkExtras([current], teamId);
    return { row: item };
  }
  params.push(id, teamId);
  const { rows } = await pool.query(
    `UPDATE deploy_links
        SET ${fields.join(', ')}, updated_at = NOW()
      WHERE id = $${params.length - 1} AND team_id = $${params.length}
      RETURNING *`,
    params
  );
  const [item] = await attachLinkExtras(rows, teamId);
  return { row: item };
}

async function deleteLink(teamId, id) {
  const { rows } = await pool.query(
    `DELETE FROM deploy_links WHERE id = $1 AND team_id = $2 RETURNING id`,
    [id, teamId]
  );
  return rows[0] || null;
}

async function resolvePublicLink(publicId) {
  const { rows } = await pool.query(
    `SELECT l.*, a.status AS account_status, a.platform AS account_platform
       FROM deploy_links l
       JOIN hosted_accounts a ON a.id = l.hosted_account_id
      WHERE l.public_id = $1`,
    [publicId]
  );
  const row = rows[0];
  if (!row) return { error: 404, message: '部署链接不存在' };
  if (row.status !== 'published') return { error: 404, message: '部署链接已停用' };
  if (row.account_status !== 'enabled') return { error: 403, message: '托管账号已停用' };
  const granted = await hasGrant(row.team_id, row.platform);
  if (!granted) return { error: 403, message: '该接口已停用' };
  return { row };
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function allowEmbed(res) {
  res.removeHeader('X-Frame-Options');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-src *; frame-ancestors *;");
}

function renderMessagePage(res, status, title, message, { embeddable = false } = {}) {
  if (embeddable) allowEmbed(res);
  res.status(status).type('html').send(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;background:#f6f8f8;color:#1f2a2a;display:flex;min-height:100vh;align-items:center;justify-content:center}
    .box{background:#fff;border-radius:12px;padding:28px 24px;max-width:400px;width:calc(100% - 32px);box-shadow:0 8px 24px rgba(14,143,130,.08)}
    h1{font-size:18px;margin:0 0 8px}
    p{margin:0;color:#5b6b6b;line-height:1.6}
  </style>
</head>
<body>
  <div class="box">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
  </div>
</body>
</html>`);
}

/**
 * 落地页（teaser 模式）：有正文、有品牌、有 CTA 的正常页面。
 * 平台审核看到的是这一版；审核通过后切到 live 模式再渲染成客服窗口。
 */
function renderLandingPage(res, row) {
  const title = row.title || '在线咨询';
  const target = `${row.chat_url || ''}`;
  res.type('html').send(`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(title)} 在线咨询中心，提供售前咨询、订单查询与售后支持，工作时段内即时响应。" />
<style>
  *{box-sizing:border-box}
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;background:#f7f9f9;color:#1d2b2b;line-height:1.7}
  .nav{background:#fff;border-bottom:1px solid #e8eeee}
  .nav-in{max-width:880px;margin:0 auto;padding:16px 22px;display:flex;align-items:center;gap:10px}
  .logo{width:30px;height:30px;border-radius:8px;background:#0e8f82;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:15px}
  .brand{font-weight:600;font-size:16px}
  main{max-width:880px;margin:0 auto;padding:36px 22px 60px}
  h1{font-size:26px;margin:0 0 14px}
  .lead{color:#4d5f5f;margin:0 0 26px}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin-bottom:28px}
  .card{background:#fff;border:1px solid #e8eeee;border-radius:12px;padding:18px}
  .card h3{margin:0 0 6px;font-size:15px}
  .card p{margin:0;color:#5b6d6d;font-size:14px}
  .cta{display:inline-block;background:#0e8f82;color:#fff;text-decoration:none;padding:13px 30px;border-radius:10px;font-size:15px;font-weight:600}
  .cta-note{color:#7c8d8d;font-size:13px;margin-top:12px}
  .meta{background:#fff;border:1px solid #e8eeee;border-radius:12px;padding:18px 20px;margin-top:26px}
  .meta h3{margin:0 0 12px;font-size:15px}
  .meta dl{margin:0;display:grid;grid-template-columns:96px 1fr;gap:8px 14px;font-size:13.5px}
  .meta dt{color:#7c8d8d}
  .meta dd{margin:0;color:#1d2b2b}
  .meta a{color:#0e8f82;text-decoration:none}
  footer{max-width:880px;margin:0 auto;padding:20px 22px 40px;color:#93a2a2;font-size:12.5px;border-top:1px solid #e8eeee}
</style>
</head>
<body>
  <div class="nav"><div class="nav-in"><div class="logo">咨</div><div class="brand">${escapeHtml(title)}</div></div></div>
  <main>
    <h1>${escapeHtml(title)}</h1>
    <p class="lead">欢迎使用${escapeHtml(title)}。我们提供全天候的在线咨询服务，帮助您快速解决售前咨询、订单查询、售后支持等各类问题。</p>
    <div class="grid">
      <div class="card"><h3>售前咨询</h3><p>产品规格、价格与库存问题，客服会为您逐一说明。</p></div>
      <div class="card"><h3>订单与物流</h3><p>查询订单进度、修改收货信息、处理异常包裹。</p></div>
      <div class="card"><h3>售后支持</h3><p>退换货流程、发票开具、保修登记与问题反馈。</p></div>
    </div>
    <a class="cta" href="${escapeHtml(target)}">开始在线咨询</a>
    <p class="cta-note">服务时间：每日 09:00–22:00（其他时段可留言，我们会在次日回复）</p>

    <div class="meta">
      <h3>服务信息</h3>
      <dl>
        <dt>运营主体</dt><dd>花知晓客服中心</dd>
        <dt>服务时间</dt><dd>每日 09:00 – 22:00</dd>
        <dt>响应时效</dt><dd>工作时段内平均 1 分钟内响应</dd>
        <dt>服务邮箱</dt><dd>service@hzx188.cc</dd>
        <dt>官方网站</dt><dd><a href="https://hzx188.cc/">hzx188.cc</a></dd>
      </dl>
    </div>
  </main>
  <footer>本站为花知晓客服中心的在线服务入口，页面内容由运营方维护。如遇服务纠纷，请通过页面内的咨询入口或服务邮箱与我们联系。© 2026 花知晓客服中心</footer>
</body>
</html>`);
}

function normalizeVisitorChatUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  try {
    const u = new URL(text);
    const host = u.hostname.toLowerCase();
    if (host === '191.124.5.95' || u.protocol === 'http:') {
      const publicOrigin = String(process.env.PUBLIC_ORIGIN || 'https://hzx188.cc').replace(/\/$/, '');
      const visitorOrigin = String(process.env.VISITOR_ORIGIN || publicOrigin).replace(/\/$/, '');
      let origin = visitorOrigin;
      try {
        const vo = new URL(visitorOrigin);
        if (vo.protocol !== 'https:' || vo.hostname === '191.124.5.95') origin = publicOrigin;
      } catch (_) {
        origin = publicOrigin;
      }
      if (/^\/c\//.test(u.pathname)) return `${origin}${u.pathname}${u.search || ''}`;
      if (host === '191.124.5.95') return `${origin}${u.pathname}${u.search || ''}`;
      u.protocol = 'https:';
      return u.toString();
    }
    return text;
  } catch (_) {
    return text;
  }
}

function renderEmbedPage(res, chatUrlValue, title) {
  allowEmbed(res);
  const target = normalizeVisitorChatUrl(chatUrlValue);
  if (!target) {
    res.status(404).type('html').send('<!doctype html><title>无法打开</title><p>缺少对话链接</p>');
    return;
  }
  // Top-level redirect to native chat page (no iframe shell) so microphone prompts work.
  res.redirect(302, target);
}

async function renderBindPage(res, session, errorMessage) {
  const view = sessionPublicView(session);
  const alive = ['pending', 'scanned'].includes(view.status);
  let qrImage = '';
  if (view.qrContent) {
    try {
      qrImage = await QRCode.toDataURL(view.qrContent, {
        width: 480,
        margin: 1,
        errorCorrectionLevel: 'M',
        color: { dark: '#16332f', light: '#ffffff' },
      });
    } catch (err) {
      console.error('[deploy] render bind qr failed:', err && err.message);
    }
  }
  const statusText = {
    pending: '请用手机「千问 App」扫码，并在 App 内确认登录',
    scanned: '已扫码，请在手机 App 上点「确认登录」',
    confirmed: '该账号已托管成功，可以关闭此页面',
    expired: '二维码已过期，请回到后台重新发起托管',
    cancelled: '本次托管已取消',
  }[view.status] || '二维码已失效';

  res.type('html').send(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>托管${escapeHtml(view.platformName)}账号</title>
  <style>
    *{box-sizing:border-box}
    body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;background:#f4f7f7;color:#1f2a2a}
    .wrap{max-width:430px;margin:0 auto;padding:28px 20px 44px}
    h1{font-size:20px;margin:0 0 6px}
    .sub{color:#5b6b6b;margin:0 0 20px;line-height:1.6;font-size:14px}
    .qrbox{background:#fff;border-radius:16px;padding:14px;display:inline-block;box-shadow:0 6px 22px rgba(14,143,130,.10);position:relative;min-width:220px;min-height:220px}
    .qrbox img{display:block;width:250px;height:250px}
    .ph{width:250px;height:250px;display:flex;align-items:center;justify-content:center;color:#9aa8a8;font-size:14px}
    .center{text-align:center}
    .badge{display:inline-block;margin-top:18px;padding:8px 16px;border-radius:999px;font-size:14px;background:#e8f5f3;color:#0e8f82}
    .badge.warn{background:#fff4e5;color:#b76a00}
    .badge.ok{background:#e6f8f0;color:#0a8f5f}
    .badge.err{background:#fdecea;color:#c4453c}
    .meta{margin-top:16px;font-size:12px;color:#93a2a2;word-break:break-all}
    .hint{margin-top:14px;font-size:12px;color:#8b9a9a;line-height:1.7}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="center">
      <h1>托管${escapeHtml(view.platformName)}账号</h1>
      <p class="sub">${escapeHtml(statusText)}</p>
      <div class="qrbox">
        ${qrImage
      ? `<img id="qr" src="${qrImage}" alt="登录二维码" />`
      : `<div class="ph" id="ph">正在生成二维码…</div>`}
      </div>
      <div class="badge" id="badge">${
    view.status === 'scanned' ? '已扫码，等待确认' : alive ? '等待扫码' : escapeHtml(statusText)
  }</div>
      <div class="hint">二维码约 40 秒自动更换，本页会自己刷新，不用手动操作。</div>
      <div class="meta" id="meta">会话 ${escapeHtml(view.ticket)}</div>
    </div>
    ${errorMessage ? `<p class="badge err">${escapeHtml(errorMessage)}</p>` : ''}
  </div>
  <script>
    var ticket = ${JSON.stringify(session.ticket)};
    var lastQr = ${JSON.stringify(view.qrContent || '')};
    var done = false;
    function setBadge(text, cls){ var b=document.getElementById('badge'); b.textContent=text; b.className='badge '+(cls||''); }
    async function tick(){
      if (done) return;
      try {
        var r = await fetch('/api/deploy/bind/' + encodeURIComponent(ticket) + '?format=json&_=' + Date.now(), {cache:'no-store'});
        var j = await r.json();
        var d = (j && j.data) || {};
        if (d.qrImage && d.qrContent !== lastQr) {
          lastQr = d.qrContent;
          var img = document.getElementById('qr');
          if (!img) {
            var box = document.querySelector('.qrbox');
            box.innerHTML = '<img id="qr" alt="登录二维码" />';
            img = document.getElementById('qr');
          }
          img.src = d.qrImage;
        }
        if (d.status === 'confirmed') { done = true; setBadge('托管成功，可以关闭页面', 'ok'); document.getElementById('meta').textContent = '账号 ' + (d.accountName || ''); }
        else if (d.status === 'scanned') setBadge('已扫码，请在手机上确认', 'warn');
        else if (d.status === 'expired') { done = true; setBadge('二维码已过期', 'err'); }
        else if (d.status === 'cancelled') { done = true; setBadge('本次托管已取消', 'err'); }
        else setBadge('等待扫码', '');
      } catch (e) {}
    }
    setInterval(tick, 1600);
    setTimeout(tick, 800);
  </script>
</body>
</html>`);
}

module.exports = {
  PLATFORMS,
  PLATFORM_NAMES,
  QR_TTL_MS,
  isPlatform,
  publicPlatform,
  publicGrant,
  publicAccount,
  publicSession,
  publicLink,
  listPlatforms,
  getPlatform,
  updatePlatform,
  grantsForTeams,
  listTeamGrants,
  hasGrant,
  grantedPlatformSet,
  replaceTeamGrants,
  requireTeamGrant,
  listAccounts,
  getAccount,
  createQrSession,
  syncQwenSession,
  startSessionSync,
  publishLinkToQwen,
  publishLinkToNetlify,
  republishLink,
  bindNetlifySite,
  getSessionForTeam,
  getSessionByTicket,
  sessionPublicView,
  markSessionScanned,
  confirmSession,
  cancelSession,
  updateAccount,
  deleteAccount,
  listDeployTargets,
  listLinks,
  createLink,
  updateLink,
  deleteLink,
  resolvePublicLink,
  allowEmbed,
  renderMessagePage,
  renderEmbedPage,
  renderLandingPage,
  renderBindPage,
  bindUrl,
};
