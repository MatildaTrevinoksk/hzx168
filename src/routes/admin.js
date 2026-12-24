const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { pool } = require('../db/pool');
const { required, requireRole, publicUser } = require('../middleware/auth');
const { listAdminDomains, allocateTeamDomain, removeTeamDomain } = require('../lib/cs');

const router = express.Router();
router.use(required, requireRole('super_admin'));

function genCode() {
  return crypto.randomBytes(6).toString('base64url').replace(/[_-]/g, 'x').slice(0, 10).toUpperCase();
}

router.get('/users', async (req, res) => {
  const keyword = typeof req.query.keyword === 'string' ? req.query.keyword.trim() : '';
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));
  const offset = (page - 1) * pageSize;
  const params = [];
  let where = "WHERE u.role = 'user'";
  if (keyword) {
    params.push(`%${keyword}%`);
    where += ` AND (u.username ILIKE $${params.length} OR u.remark ILIKE $${params.length})`;
  }
  try {
    const totalRes = await pool.query(`SELECT COUNT(*)::int AS total FROM users u ${where}`, params);
    // platform_grants 是历史授权，只随用户列表带回，不再决定接口是否可用。
    const listRes = await pool.query(
      `SELECT u.*, COALESCE((
          SELECT json_agg(g.platform ORDER BY g.platform)
            FROM team_platform_grants g
           WHERE g.team_id = u.id
             AND g.platform NOT IN ('qwen', 'netlify')
        ), '[]'::json) AS platform_grants
         FROM users u
         ${where}
         ORDER BY u.created_at DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pageSize, offset]
    );
    res.json({
      code: 0,
      data: {
        list: listRes.rows.map((row) => ({ ...publicUser(row), platformGrants: row.platform_grants || [] })),
        total: totalRes.rows[0].total,
        page,
        pageSize,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '获取用户列表失败' });
  }
});

router.patch('/users/:id/status', async (req, res) => {
  const id = Number(req.params.id);
  const enabled = req.body && req.body.enabled;
  if (!Number.isInteger(id) || typeof enabled !== 'boolean') {
    return res.status(400).json({ code: 400, message: '参数不正确' });
  }
  if (id === req.user.id) {
    return res.status(400).json({ code: 400, message: '不能停用当前账号' });
  }
  const status = enabled ? 'enabled' : 'disabled';
  try {
    const { rows } = await pool.query(
      `UPDATE users
       SET status = $1, updated_at = NOW()
       WHERE id = $2 AND role = 'user'
       RETURNING *`,
      [status, id]
    );
    if (!rows[0]) {
      return res.status(404).json({ code: 404, message: '用户不存在' });
    }
    res.json({ code: 0, message: enabled ? '已启用' : '已停用', data: publicUser(rows[0]) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '更新状态失败' });
  }
});


router.delete('/users/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ code: 400, message: '参数不正确' });
  }
  if (id === req.user.id) {
    return res.status(400).json({ code: 400, message: '不能删除当前登录账号' });
  }
  try {
    const { rows } = await pool.query(
      `DELETE FROM users
        WHERE id = $1 AND role = 'user'
        RETURNING id, username`,
      [id]
    );
    if (!rows[0]) {
      return res.status(404).json({ code: 404, message: '用户不存在或不可删除' });
    }
    res.json({ code: 0, message: '用户已删除', data: rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '删除用户失败' });
  }
});

// 重置普通用户（role = 'user'）的登录密码。只允许重置 role = 'user' 的账号，超级管理员不在可重置范围内。
router.post('/users/:id/reset-password', async (req, res) => {
  const id = Number(req.params.id);
  let password = req.body && req.body.password;
  const generate = !!(req.body && req.body.generate);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ code: 400, message: '参数不正确' });
  }
  if (generate || password === undefined || password === null || password === '') {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    password = Array.from(crypto.randomBytes(12), (b) => chars[b % chars.length]).join('');
  }
  if (typeof password !== 'string' || password.length < 6 || password.length > 64) {
    return res.status(400).json({ code: 400, message: '密码长度需为 6-64 位' });
  }
  try {
    const hash = await bcrypt.hash(password, 12);
    const { rows } = await pool.query(
      `UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2 AND role = 'user' RETURNING id, username`,
      [hash, id]
    );
    if (!rows[0]) {
      return res.status(404).json({ code: 404, message: '用户不存在或不可重置' });
    }
    res.json({ code: 0, message: '密码已重置', data: { id: rows[0].id, username: rows[0].username, password } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '重置密码失败' });
  }
});

router.patch('/users/:id/remark', async (req, res) => {
  const id = Number(req.params.id);
  const remark = req.body && req.body.remark;
  if (!Number.isInteger(id) || typeof remark !== 'string' || remark.length > 200) {
    return res.status(400).json({ code: 400, message: '备注需为不超过 200 字的文本' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE users
       SET remark = $1, updated_at = NOW()
       WHERE id = $2 AND role = 'user'
       RETURNING *`,
      [remark, id]
    );
    if (!rows[0]) {
      return res.status(404).json({ code: 404, message: '用户不存在' });
    }
    res.json({ code: 0, message: '备注已更新', data: publicUser(rows[0]) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '更新备注失败' });
  }
});

router.get('/invite-codes', async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));
  const offset = (page - 1) * pageSize;
  try {
    const totalRes = await pool.query('SELECT COUNT(*)::int AS total FROM invite_codes');
    const listRes = await pool.query(
      `SELECT id, code, created_by, max_uses, used_count, status, remark, expires_at, created_at
       FROM invite_codes
       ORDER BY created_at DESC
       LIMIT $1 OFFSET $2`,
      [pageSize, offset]
    );
    res.json({
      code: 0,
      data: {
        list: listRes.rows.map((row) => ({
          id: row.id,
          code: row.code,
          createdBy: row.created_by,
          maxUses: row.max_uses,
          usedCount: row.used_count,
          status: row.status,
          remark: row.remark,
          expiresAt: row.expires_at,
          createdAt: row.created_at,
        })),
        total: totalRes.rows[0].total,
        page,
        pageSize,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '获取邀请码失败' });
  }
});

router.post('/invite-codes', async (req, res) => {
  const maxUses = Number(req.body && req.body.maxUses) || 1;
  const remark = typeof (req.body && req.body.remark) === 'string' ? req.body.remark : '';
  const expiresAt = req.body && req.body.expiresAt ? new Date(req.body.expiresAt) : null;
  if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1000) {
    return res.status(400).json({ code: 400, message: '使用次数需为 1-1000 的整数' });
  }
  if (remark.length > 200) {
    return res.status(400).json({ code: 400, message: '备注需不超过 200 字' });
  }
  if (expiresAt && Number.isNaN(expiresAt.getTime())) {
    return res.status(400).json({ code: 400, message: '过期时间不正确' });
  }
  try {
    let code = genCode();
    for (let i = 0; i < 5; i += 1) {
      const exists = await pool.query('SELECT id FROM invite_codes WHERE code = $1', [code]);
      if (exists.rowCount === 0) break;
      code = genCode();
    }
    const { rows } = await pool.query(
      `INSERT INTO invite_codes (code, created_by, max_uses, remark, expires_at)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [code, req.user.id, maxUses, remark, expiresAt]
    );
    const row = rows[0];
    res.status(201).json({
      code: 0,
      message: '邀请码已创建',
      data: {
        id: row.id,
        code: row.code,
        createdBy: row.created_by,
        maxUses: row.max_uses,
        usedCount: row.used_count,
        status: row.status,
        remark: row.remark,
        expiresAt: row.expires_at,
        createdAt: row.created_at,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '创建邀请码失败' });
  }
});

router.patch('/invite-codes/:id/status', async (req, res) => {
  const id = Number(req.params.id);
  const enabled = req.body && req.body.enabled;
  if (!Number.isInteger(id) || typeof enabled !== 'boolean') {
    return res.status(400).json({ code: 400, message: '参数不正确' });
  }
  const status = enabled ? 'enabled' : 'disabled';
  try {
    const { rows } = await pool.query(
      `UPDATE invite_codes SET status = $1 WHERE id = $2 RETURNING *`,
      [status, id]
    );
    if (!rows[0]) {
      return res.status(404).json({ code: 404, message: '邀请码不存在' });
    }
    res.json({ code: 0, message: enabled ? '已启用' : '已停用', data: { id: rows[0].id, status: rows[0].status } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '更新邀请码失败' });
  }
});


// 删除邀请码。删除后该码不能再用于注册；已用该码注册的用户不受影响。
router.delete('/invite-codes/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ code: 400, message: '参数不正确' });
  }
  try {
    const { rows } = await pool.query(
      'DELETE FROM invite_codes WHERE id = $1 RETURNING id, code',
      [id]
    );
    if (!rows[0]) {
      return res.status(404).json({ code: 404, message: '邀请码不存在' });
    }
    res.json({ code: 0, message: '邀请码已删除', data: rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '删除邀请码失败' });
  }
});

router.patch('/users/:id/seat-quota', async (req, res) => {
  const id = Number(req.params.id);
  const seatQuota = req.body && req.body.seatQuota;
  if (!Number.isInteger(id) || !Number.isInteger(seatQuota) || seatQuota < -1 || seatQuota > 9999) {
    return res.status(400).json({ code: 400, message: '坐席数量需为 -1、0 或 1-9999 的整数' });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE users
          SET seat_quota = $1, updated_at = NOW()
        WHERE id = $2 AND role = 'user'
        RETURNING *`,
      [seatQuota, id]
    );
    if (!rows[0]) {
      return res.status(404).json({ code: 404, message: '用户不存在' });
    }
    res.json({ code: 0, message: '坐席数量已更新', data: publicUser(rows[0]) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '更新坐席数量失败' });
  }
});

router.get('/domains', async (req, res) => {
  const list = await listAdminDomains();
  res.json({ code: 0, data: { list } });
});

router.post('/domains', async (req, res) => {
  const domain = req.body && req.body.domain;
  const teamId = Number(req.body && (req.body.teamId || req.body.team_id));
  if (!Number.isInteger(teamId)) {
    return res.status(400).json({ code: 400, message: '参数不正确' });
  }
  const result = await allocateTeamDomain(domain, teamId);
  if (result.error) return res.status(result.error).json({ code: result.error, message: result.message });
  res.status(201).json({ code: 0, message: '已分配域名', data: { list: result.list } });
});

router.delete('/domains/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ code: 400, message: '参数不正确' });
  const row = await removeTeamDomain(id);
  if (!row) return res.status(404).json({ code: 404, message: '记录不存在' });
  res.json({ code: 0, message: '已移除域名' });
});


const domainPoolAdminRoutes = require('./domain-pool-admin');
router.use(domainPoolAdminRoutes);

const deployAdminRoutes = require('./deploy-admin');
router.use(deployAdminRoutes);

const jumpAdminRoutes = require('./jump-admin');
router.use(jumpAdminRoutes);

// 入口部署不再按团队授权，授权页和授权接口已下线。
// team_portal_grants 表保留，访问时不读取。

module.exports = router;


