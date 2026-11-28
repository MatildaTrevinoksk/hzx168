const crypto = require('crypto');
const { pool } = require('../db/pool');
const { slug } = require('../db/migrate');
const { PUBLIC_ORIGIN, chatUrl, withAgentDomain } = require('./cs');

const PLATFORMS = ['qwen', 'doubao'];
const PLATFORM_NAMES = { qwen: '千问', doubao: '豆包' };
const QR_TTL_MS = 5 * 60 * 1000;

function isPlatform(value) {
  return PLATFORMS.includes(value);
}

function publicOrigin() {
  return String(PUBLIC_ORIGIN || 'https://hzx168.cc').replace(/\/$/, '');
}

function embedUrl(publicId) {
  return `${publicOrigin()}/api/deploy/go/${publicId}`;
}

function bindUrl(ticket) {
  return `${publicOrigin()}/api/deploy/bind/${ticket}`;
}

function maskSecret(value) {
  const text = typeof value === 'string' ? value : '';
  if (!text) return '';
  if (text.length <= 4) return '****';
  return `${'*'.repeat(Math.max(4, text.length - 4))}${text.slice(-4)}`;
}

function publicPlatform(row, { includeSecret = false } = {}) {
  const extra = row.extra && typeof row.extra === 'object' ? row.extra : {};
  const data = {
    id: row.id,
    code: row.code,
    name: row.name,
    status: row.status,
    hasSecret: Boolean(row.app_id || row.app_secret),
    appId: row.app_id || '',
    extra,
    updatedAt: row.updated_at,
  };
  if (includeSecret) {
    data.appSecretMasked = maskSecret(row.app_secret);
  }
  return data;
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
    qrContent: bindUrl(row.ticket),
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
  if (patch.appId !== undefined) {
    if (typeof patch.appId !== 'string' || patch.appId.length > 256) {
      return { error: 400, message: 'App ID 不正确' };
    }
    params.push(patch.appId.trim());
    fields.push(`app_id = $${params.length}`);
  }
  if (patch.appSecret !== undefined) {
    if (typeof patch.appSecret !== 'string' || patch.appSecret.length > 512) {
      return { error: 400, message: '密钥不正确' };
    }
    if (patch.appSecret !== '') {
      params.push(patch.appSecret);
      fields.push(`app_secret = $${params.length}`);
    }
  }
  if (patch.extra !== undefined) {
    if (patch.extra === null || typeof patch.extra !== 'object' || Array.isArray(patch.extra)) {
      return { error: 400, message: '附加配置不正确' };
    }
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

async function hasGrant(teamId, platform) {
  const { rows } = await pool.query(
    `SELECT g.id
       FROM team_platform_grants g
       JOIN deploy_platforms p ON p.code = g.platform
      WHERE g.team_id = $1
        AND g.platform = $2
        AND p.status = 'enabled'`,
    [teamId, platform]
  );
  return Boolean(rows[0]);
}

async function grantedPlatformSet(teamId) {
  const rows = await listTeamGrants(teamId);
  const set = new Set();
  for (const row of rows) {
    if (row.platform_status === 'enabled') set.add(row.platform);
  }
  return set;
}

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
  if (!ok) return { error: 403, message: '没有该接口权限' };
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
  await pool.query(
    `UPDATE hosted_account_sessions
        SET status = 'expired', updated_at = NOW()
      WHERE status IN ('pending', 'scanned')
        AND expires_at <= NOW()`
  );
}

async function createQrSession(teamId, platform, actor) {
  const grant = await requireTeamGrant(teamId, platform);
  if (grant.error) return grant;
  await expireSessions();
  const ticket = crypto.randomBytes(24).toString('base64url');
  const { rows } = await pool.query(
    `INSERT INTO hosted_account_sessions (
       team_id, platform, ticket, status, created_by_type, created_by_id, expires_at
     ) VALUES ($1, $2, $3, 'pending', $4, $5, NOW() + INTERVAL '5 minutes')
     RETURNING *`,
    [teamId, platform, ticket, actor.actorType, actor.actorId]
  );
  return { row: rows[0] };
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
  if (grant.error) return { error: 403, message: '该团队已失去接口权限' };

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
  return rows[0] || null;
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
  return { row: item };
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
  if (!granted) return { error: 403, message: '该团队已失去接口权限' };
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

function renderEmbedPage(res, chatUrlValue, title) {
  allowEmbed(res);
  const src = escapeHtml(chatUrlValue);
  res.type('html').send(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1" />
  <title>${escapeHtml(title || '在线客服')}</title>
  <style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;background:#fff}html,body{height:100%;overflow:hidden}</style>
</head>
<body>
  <iframe src="${src}" allow="clipboard-read;clipboard-write;microphone;camera" allowfullscreen></iframe>
</body>
</html>`);
}

function renderBindPage(res, session, errorMessage) {
  const view = sessionPublicView(session);
  const disabled = !['pending', 'scanned'].includes(view.status);
  const statusText = {
    pending: '请确认要托管的账号信息',
    scanned: '请确认要托管的账号信息',
    confirmed: '该账号已托管成功，可以关闭此页面',
    expired: '二维码已过期，请回到后台重新扫码',
    cancelled: '该二维码已取消',
  }[view.status] || '二维码已失效';
  res.type('html').send(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>托管${escapeHtml(view.platformName)}账号</title>
  <style>
    body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;background:#f6f8f8;color:#1f2a2a}
    .wrap{max-width:420px;margin:0 auto;padding:28px 20px 40px}
    h1{font-size:20px;margin:0 0 8px}
    .sub{color:#5b6b6b;margin:0 0 20px;line-height:1.6}
    label{display:block;margin:0 0 6px;font-size:14px}
    input{width:100%;box-sizing:border-box;border:1px solid #d7e0df;border-radius:8px;padding:10px 12px;font-size:16px;margin-bottom:14px}
    button{width:100%;border:0;border-radius:8px;background:#0e8f82;color:#fff;font-size:16px;padding:12px;cursor:pointer}
    button[disabled]{background:#9bbfbb;cursor:not-allowed}
    .err{color:#c4453c;margin:0 0 12px}
    .ok{color:#0e8f82}
  </style>
</head>
<body>
  <div class="wrap">
    <h1>托管${escapeHtml(view.platformName)}账号</h1>
    <p class="sub">${escapeHtml(statusText)}</p>
    ${errorMessage ? `<p class="err">${escapeHtml(errorMessage)}</p>` : ''}
    ${view.status === 'confirmed' ? '<p class="ok">托管完成。</p>' : ''}
    ${disabled ? '' : `
    <form method="post" action="">
      <label for="accountName">账号名称</label>
      <input id="accountName" name="accountName" required maxlength="128" placeholder="例如：官方客服号" />
      <label for="displayName">备注名（可选）</label>
      <input id="displayName" name="displayName" maxlength="64" placeholder="团队内部备注" />
      <button type="submit">确认托管</button>
    </form>`}
  </div>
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
  renderBindPage,
  bindUrl,
};
