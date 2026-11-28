const express = require('express');
const bcrypt = require('bcryptjs');
const { pool } = require('../db/pool');
const { signToken, signAgentToken, publicUser, required } = require('../middleware/auth');
const { publicAgent, agentPublicProfile, publicAgentResolved, withAgentDomain } = require('../lib/cs');
const { getClientIp, lookupGeo } = require('../lib/geo');

const router = express.Router();

function validUsername(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_]{3,32}$/.test(value);
}

function validPassword(value) {
  return typeof value === 'string' && value.length >= 6 && value.length <= 64;
}

router.post('/register', async (req, res) => {
  const { username, password, inviteCode } = req.body || {};
  if (!validUsername(username)) {
    return res.status(400).json({ code: 400, message: '用户名需为 3-32 位字母、数字或下划线' });
  }
  if (!validPassword(password)) {
    return res.status(400).json({ code: 400, message: '密码长度需为 6-64 位' });
  }
  if (!inviteCode || typeof inviteCode !== 'string') {
    return res.status(400).json({ code: 400, message: '邀请码必填' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const codeRes = await client.query(
      `SELECT * FROM invite_codes
       WHERE code = $1
       FOR UPDATE`,
      [inviteCode.trim()]
    );
    const invite = codeRes.rows[0];
    if (!invite) {
      await client.query('ROLLBACK');
      return res.status(400).json({ code: 400, message: '邀请码无效' });
    }
    if (invite.status !== 'enabled') {
      await client.query('ROLLBACK');
      return res.status(400).json({ code: 400, message: '邀请码已停用' });
    }
    if (invite.expires_at && new Date(invite.expires_at) < new Date()) {
      await client.query('ROLLBACK');
      return res.status(400).json({ code: 400, message: '邀请码已过期' });
    }
    if (invite.used_count >= invite.max_uses) {
      await client.query('ROLLBACK');
      return res.status(400).json({ code: 400, message: '邀请码已用完' });
    }

    const exists = await client.query('SELECT id FROM users WHERE username = $1', [username]);
    if (exists.rowCount > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ code: 409, message: '用户名已存在' });
    }

    const hash = await bcrypt.hash(password, 12);
    const userRes = await client.query(
      `INSERT INTO users (username, password_hash, role, status, seat_quota, chat_slug)
       VALUES ($1, $2, 'user', 'enabled', -1, $1)
       RETURNING *`,
      [username, hash]
    );
    await client.query(
      `UPDATE invite_codes
       SET used_count = used_count + 1
       WHERE id = $1`,
      [invite.id]
    );
    await client.query('COMMIT');
    const user = userRes.rows[0];
    return res.status(201).json({
      code: 0,
      message: '注册成功',
      data: { token: signToken(user), user: publicUser(user) },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    return res.status(500).json({ code: 500, message: '注册失败' });
  } finally {
    client.release();
  }
});

async function loginAgent(req, res, agent) {
  if (!(await bcrypt.compare(req.body.password, agent.password_hash))) {
    return res.status(401).json({ code: 401, message: '用户名或密码错误' });
  }
  if (agent.status !== 'enabled' || agent.team_status !== 'enabled') {
    return res.status(403).json({ code: 403, message: '账号已停用' });
  }
  const ip = getClientIp(req);
  const geo = await lookupGeo(ip);
  const updated = await pool.query(
    `UPDATE agents
        SET last_login_at = NOW(),
            last_login_ip = $1,
            last_login_province = $2,
            last_login_city = $3,
            updated_at = NOW()
      WHERE id = $4
      RETURNING *`,
    [geo.ip || ip || '', geo.province || '', geo.city || '', agent.id]
  );
  const saved = updated.rows[0] || agent;
  return res.json({
    code: 0,
    message: '登录成功',
    data: {
      role: 'agent',
      token: signAgentToken(saved),
      agent: { ...(await publicAgentResolved(saved)), ...agentPublicProfile(await withAgentDomain(saved)) },
    },
  });
}

router.post('/login', async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ code: 400, message: '请输入用户名和密码' });
  }
  try {
    const { rows } = await pool.query('SELECT * FROM users WHERE username = $1', [username]);
    const user = rows[0];
    if (user) {
      if (!(await bcrypt.compare(password, user.password_hash))) {
        return res.status(401).json({ code: 401, message: '用户名或密码错误' });
      }
      if (user.status !== 'enabled') {
        return res.status(403).json({ code: 403, message: '账号已停用' });
      }
      return res.json({
        code: 0,
        message: '登录成功',
        data: { role: user.role, token: signToken(user), user: publicUser(user) },
      });
    }
    const agentRes = await pool.query(
      `SELECT a.*, u.status AS team_status
         FROM agents a
         JOIN users u ON u.id = a.team_id
        WHERE a.username = $1`,
      [username]
    );
    const agent = agentRes.rows[0];
    if (!agent) {
      return res.status(401).json({ code: 401, message: '用户名或密码错误' });
    }
    return loginAgent(req, res, agent);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ code: 500, message: '登录失败' });
  }
});

router.get('/me', required, (req, res) => {
  res.json({ code: 0, data: publicUser(req.user) });
});

router.post('/logout', required, (req, res) => {
  res.json({ code: 0, message: '已退出' });
});

module.exports = router;
