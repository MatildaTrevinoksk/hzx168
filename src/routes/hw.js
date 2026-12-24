const express = require('express');
const bcrypt = require('bcrypt');
const { pool } = require('../db/pool');
const { signAgentToken } = require('../middleware/auth');
const {
  agentPublicProfile,
  publicAgentResolved,
  withAgentDomain,
} = require('../lib/cs');
const { getClientIp, lookupGeo } = require('../lib/geo');
const { isTeamPlanActive } = require('../lib/plan');

const router = express.Router();

const CODE_RE = /^[A-Za-z0-9_-]{6,32}$/;

async function findByOperatorCode(code) {
  if (!CODE_RE.test(code || '')) return null;
  const { rows } = await pool.query(
    `SELECT a.*, u.status AS team_status, u.plan_code AS team_plan_code, u.plan_expires_at AS team_plan_expires_at
       FROM agents a
       JOIN users u ON u.id = a.team_id
      WHERE a.operator_code = $1`,
    [code]
  );
  return rows[0] || null;
}

// 话务页打开时校验随机码，返回该客服对外展示的名称和头像
router.get('/:code', async (req, res) => {
  try {
    const agent = await findByOperatorCode(req.params.code);
    if (!agent) {
      return res.status(404).json({ code: 404, message: '话务地址无效' });
    }
    const profile = agentPublicProfile(await withAgentDomain(agent));
    return res.json({
      code: 0,
      data: {
        operatorCode: agent.operator_code,
        name: profile.nickname || profile.name || agent.name,
        avatar: profile.avatar || '',
        enabled: agent.status === 'enabled' && agent.team_status === 'enabled' && isTeamPlanActive({ role: 'user', plan_code: agent.team_plan_code, plan_expires_at: agent.team_plan_expires_at }),
      },
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ code: 500, message: '服务器错误' });
  }
});

// 话务页登录：与对应客服同一套账号密码，但账号必须是这个随机码绑定的客服
router.post('/:code/login', async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ code: 400, message: '请输入用户名和密码' });
  }
  try {
    const bound = await findByOperatorCode(req.params.code);
    if (!bound) {
      return res.status(404).json({ code: 404, message: '话务地址无效' });
    }
    const { rows } = await pool.query(
      `SELECT a.*, u.status AS team_status, u.plan_code AS team_plan_code, u.plan_expires_at AS team_plan_expires_at
         FROM agents a
         JOIN users u ON u.id = a.team_id
        WHERE a.username = $1`,
      [String(username).trim()]
    );
    const agent = rows[0];
    if (!agent || !(await bcrypt.compare(password, agent.password_hash))) {
      return res.status(401).json({ code: 401, message: '用户名或密码错误' });
    }
    if (agent.id !== bound.id) {
      return res.status(403).json({ code: 403, message: '该账号不能从这个话务地址登录' });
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
        token: signAgentToken(saved),
        agent: { ...(await publicAgentResolved(saved)), ...agentPublicProfile(await withAgentDomain(saved)) },
        operatorCode: bound.operator_code,
      },
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ code: 500, message: '登录失败' });
  }
});

module.exports = router;
