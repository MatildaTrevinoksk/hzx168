'use strict';

/**
 * 入口部署（portal）
 *
 * 与 deploy-links 平行的独立模块：
 *   - 超管按团队维度开通权限（team_portal_grants）
 *   - 有权限的团队可以创建对外入口（portal_entries）
 *   - 公开访问 /api/portal/:slug 直接落到对应客服
 */

const crypto = require('crypto');
const { pool } = require('../db/pool');
const { PUBLIC_ORIGIN } = require('./cs');

const STATUSES = ['enabled', 'disabled'];

function publicOrigin() {
  return PUBLIC_ORIGIN || 'https://hzx168.cc';
}

function entryUrl(slug) {
  return `${publicOrigin()}/api/portal/${slug}`;
}

function genSlug() {
  return crypto.randomBytes(6).toString('base64url').replace(/[_-]/g, 'x').slice(0, 10);
}

function publicGrant(row) {
  return {
    teamId: row.team_id,
    enabled: Boolean(row.enabled),
    grantedBy: row.granted_by || null,
    updatedAt: row.updated_at,
  };
}

function publicEntry(row) {
  return {
    id: row.id,
    title: row.title || '',
    slug: row.slug,
    targetSlug: row.target_slug,
    url: entryUrl(row.slug),
    status: row.status,
    note: row.note || '',
    jumpUrl: row.jump_url || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 该团队是否开了入口部署权限 */
async function hasGrant(teamId) {
  const { rows } = await pool.query(
    `SELECT enabled FROM team_portal_grants WHERE team_id = $1`,
    [teamId]
  );
  return Boolean(rows[0] && rows[0].enabled);
}

async function listGrants(teamIds) {
  if (!teamIds || !teamIds.length) return [];
  const { rows } = await pool.query(
    `SELECT * FROM team_portal_grants WHERE team_id = ANY($1::int[])`,
    [teamIds]
  );
  return rows;
}

async function setGrant(teamId, enabled, grantedBy) {
  const team = await pool.query(`SELECT id FROM users WHERE id = $1 AND role = 'user'`, [teamId]);
  if (!team.rows[0]) return { error: 404, message: '团队不存在' };
  const { rows } = await pool.query(
    `INSERT INTO team_portal_grants (team_id, enabled, granted_by, updated_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (team_id) DO UPDATE
       SET enabled = EXCLUDED.enabled,
           granted_by = EXCLUDED.granted_by,
           updated_at = NOW()
     RETURNING *`,
    [teamId, Boolean(enabled), grantedBy || null]
  );
  return { row: rows[0] };
}

/** 超管视角：团队列表 + 各自权限状态 */
async function listTeamsWithGrant(keyword) {
  const params = [];
  let where = `WHERE u.role = 'user'`;
  if (keyword) {
    params.push(`%${keyword}%`);
    where += ` AND (u.username ILIKE $${params.length} OR u.cs_nickname ILIKE $${params.length})`;
  }
  const { rows } = await pool.query(
    `SELECT u.id, u.username, u.cs_nickname, u.status, u.chat_slug,
            COALESCE(g.enabled, false) AS portal_enabled,
            g.updated_at AS grant_updated_at
       FROM users u
       LEFT JOIN team_portal_grants g ON g.team_id = u.id
       ${where}
      ORDER BY u.id DESC
      LIMIT 200`,
    params
  );
  return rows.map((row) => ({
    id: row.id,
    username: row.username,
    nickname: row.cs_nickname || row.username,
    status: row.status,
    chatSlug: row.chat_slug || '',
    portalEnabled: Boolean(row.portal_enabled),
    grantUpdatedAt: row.grant_updated_at || null,
  }));
}

async function listEntries(teamId) {
  const { rows } = await pool.query(
    `SELECT * FROM portal_entries WHERE team_id = $1 ORDER BY id DESC LIMIT 200`,
    [teamId]
  );
  return rows.map(publicEntry);
}

async function listEntriesWithCount(teamIds) {
  if (!teamIds || !teamIds.length) return new Map();
  const { rows } = await pool.query(
    `SELECT team_id, COUNT(*)::int AS cnt FROM portal_entries WHERE team_id = ANY($1::int[]) GROUP BY team_id`,
    [teamIds]
  );
  const map = new Map();
  for (const r of rows) map.set(r.team_id, r.cnt);
  return map;
}

async function createEntry(teamId, input) {
  const grant = await hasGrant(teamId);
  if (!grant) return { error: 403, message: '未开通入口部署权限，请联系超级管理员' };

  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (title.length > 64) return { error: 400, message: '名称需不超过 64 字' };

  const targetSlug = typeof input.targetSlug === 'string' ? input.targetSlug.trim() : '';

  // targetSlug 可空：空着就必须有自定义跳转链接
  if (targetSlug) {
    const own = await pool.query(
      `SELECT 1 FROM users WHERE id = $1 AND chat_slug = $2
       UNION ALL
       SELECT 1 FROM agents WHERE team_id = $1 AND chat_slug = $2`,
      [teamId, targetSlug]
    );
    if (!own.rows.length) return { error: 400, message: '只能指定本团队的客服或座席' };
  }

  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 200) : '';

  // 自定义跳转链接：填了就 302 过去，不填就走客服页
  const jumpUrl = typeof input.jumpUrl === 'string' ? input.jumpUrl.trim().slice(0, 1000) : '';
  const badCreate = jumpUrl.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
    .find((x) => !/^https?:\/\//i.test(x));
  if (badCreate) {
    return { error: 400, message: '每行跳转链接都必须以 http:// 或 https:// 开头' };
  }

  if (!targetSlug && !jumpUrl) {
    return { error: 400, message: '要么选择客服，要么填写自定义跳转链接' };
  }

  for (let i = 0; i < 5; i += 1) {
    const slug = genSlug();
    try {
      const { rows } = await pool.query(
        `INSERT INTO portal_entries (team_id, title, slug, target_slug, status, note, jump_url)
         VALUES ($1, $2, $3, $4, 'enabled', $5, $6)
         RETURNING *`,
        [teamId, title || targetSlug || slug, slug, targetSlug || '', note, jumpUrl]
      );
      return { row: publicEntry(rows[0]) };
    } catch (err) {
      if (err && err.code === '23505') continue;
      throw err;
    }
  }
  return { error: 500, message: '生成入口失败，请重试' };
}

async function updateEntry(teamId, id, patch) {
  const current = await pool.query(
    `SELECT * FROM portal_entries WHERE id = $1 AND team_id = $2`,
    [id, teamId]
  );
  if (!current.rows[0]) return { error: 404, message: '入口不存在' };

  const fields = [];
  const params = [];
  if (patch.title !== undefined) {
    const t = String(patch.title).trim();
    if (t.length > 64) return { error: 400, message: '名称需不超过 64 字' };
    params.push(t);
    fields.push(`title = $${params.length}`);
  }
  if (patch.status !== undefined) {
    if (!STATUSES.includes(patch.status)) return { error: 400, message: '状态不正确' };
    params.push(patch.status);
    fields.push(`status = $${params.length}`);
  }
  if (patch.jumpUrl !== undefined) {
    const j = String(patch.jumpUrl).trim().slice(0, 2000);
    const badUpdate = j.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
      .find((x) => !/^https?:\/\//i.test(x));
    if (badUpdate) {
      return { error: 400, message: '每行跳转链接都必须以 http:// 或 https:// 开头' };
    }
    params.push(j);
    fields.push(`jump_url = $${params.length}`);
  }
  if (patch.note !== undefined) {
    params.push(String(patch.note).slice(0, 200));
    fields.push(`note = $${params.length}`);
  }
  if (!fields.length) return { error: 400, message: '没有要修改的内容' };

  params.push(id, teamId);
  const { rows } = await pool.query(
    `UPDATE portal_entries SET ${fields.join(', ')}, updated_at = NOW()
      WHERE id = $${params.length - 1} AND team_id = $${params.length}
      RETURNING *`,
    params
  );
  return { row: publicEntry(rows[0]) };
}

async function deleteEntries(teamId, ids) {
  if (!Array.isArray(ids) || !ids.length) return 0;
  const clean = ids.map((x) => Number(x)).filter((x) => Number.isInteger(x));
  if (!clean.length) return 0;
  const { rowCount } = await pool.query(
    `DELETE FROM portal_entries WHERE team_id = $1 AND id = ANY($2::int[])`,
    [teamId, clean]
  );
  return rowCount;
}

async function deleteEntry(teamId, id) {
  const { rows } = await pool.query(
    `DELETE FROM portal_entries WHERE id = $1 AND team_id = $2 RETURNING id`,
    [id, teamId]
  );
  return rows[0] || null;
}

/** 公开访问：入口 → 目标客服 */
async function resolveEntry(slug) {
  const { rows } = await pool.query(
    `SELECT e.*, u.status AS team_status, u.chat_slug AS team_chat_slug
       FROM portal_entries e
       JOIN users u ON u.id = e.team_id
      WHERE e.slug = $1`,
    [slug]
  );
  const row = rows[0];
  if (!row) return { error: 404, message: '入口不存在' };
  if (row.status !== 'enabled') return { error: 403, message: '入口已停用' };
  if (row.team_status !== 'enabled') return { error: 403, message: '该团队已停用' };
  return { row };
}

module.exports = {
  STATUSES,
  publicGrant,
  publicEntry,
  entryUrl,
  hasGrant,
  listGrants,
  setGrant,
  listTeamsWithGrant,
  listEntries,
  listEntriesWithCount,
  createEntry,
  updateEntry,
  deleteEntry,
  deleteEntries,
  resolveEntry,
};
