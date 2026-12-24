const express = require('express');
const bcrypt = require('bcrypt');
const { pool } = require('../db/pool');
const { signToken, signAgentToken, publicUser, required } = require('../middleware/auth');
const { publicAgent, agentPublicProfile, publicAgentResolved, withAgentDomain } = require('../lib/cs');
const { getClientIp, lookupGeo } = require('../lib/geo');
const { isTeamPlanActive } = require('../lib/plan');
const turnstile = require('../lib/turnstile');

const router = express.Router();

function validUsername(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_]{3,32}$/.test(value);
}

function validPassword(value) {
  return typeof value === 'string' && value.length >= 6 && value.length <= 64;
}

router.get('/captcha-config', (req, res) => {
  res.json({ code: 0, data: turnstile.getPublicConfig() });
});

router.post('/register', async (req, res) => {
  const { username, password } = req.body || {};
  const captchaToken =
    (req.body && (req.body.turnstileToken || req.body['cf-turnstile-response'] || req.body.captchaToken)) || '';
  const captchaCheck = await turnstile.verifyTurnstile(captchaToken, getClientIp(req), 'register');
  if (!captchaCheck.ok) {
    return res.status(400).json({ code: 40001, message: captchaCheck.message || '请先完成 Cloudflare 人机验证' });
  }
  const cleanUser = typeof username === 'string' ? username.trim() : '';
  if (!validUsername(cleanUser)) {
    return res.status(400).json({ code: 400, message: '用户名需为 3-32 位字母、数字或下划线' });
  }
  if (!validPassword(password)) {
    return res.status(400).json({ code: 400, message: '密码长度需为 6-64 位' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const exists = await client.query('SELECT id FROM users WHERE username = $1', [cleanUser]);
    if (exists.rowCount > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ code: 409, message: '用户名已存在' });
    }
    const agentExists = await client.query('SELECT id FROM agents WHERE username = $1', [cleanUser]);
    if (agentExists.rowCount > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ code: 409, message: '用户名已存在' });
    }

    const hash = await bcrypt.hash(password, 12);
    const userRes = await client.query(
      `INSERT INTO users (username, password_hash, role, status, seat_quota, chat_slug, plan_code, plan_expires_at)
       VALUES ($1, $2, 'user', 'enabled', -1, $1, 'free', NULL)
       RETURNING *`,
      [cleanUser, hash]
    );
    await client.query('COMMIT');
    const user = userRes.rows[0];
    return res.status(201).json({
      code: 0,
      message: '注册成功',
      data: { role: user.role, token: signToken(user), user: publicUser(user) },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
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
  if (!isTeamPlanActive({ role: 'user', plan_code: agent.team_plan_code, plan_expires_at: agent.team_plan_expires_at })) {
    return res.status(403).json({ code: 40301, message: '所属团队套餐未开通或已到期' });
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
      `SELECT a.*, u.status AS team_status, u.plan_code AS team_plan_code, u.plan_expires_at AS team_plan_expires_at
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
