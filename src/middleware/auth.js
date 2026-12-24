const jwt = require('jsonwebtoken');
const { pool } = require('../db/pool');
const { publicAvatar, publicAvatarOriginal } = require('../lib/cs');
const { isTeamPlanActive, getPlanSummary } = require('../lib/plan');

function signToken(user) {
  return jwt.sign(
    { typ: 'user', sub: user.id, username: user.username, role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
}

function signAgentToken(agent) {
  return jwt.sign(
    { typ: 'agent', sub: agent.id, teamId: agent.team_id, username: agent.username, role: 'agent' },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
}

function signVisitorToken(visitor, conversation, channel) {
  return jwt.sign(
    {
      typ: 'visitor',
      sub: visitor.id,
      conversationId: conversation.id,
      ownerType: channel.ownerType,
      ownerId: channel.owner.id,
      slug: channel.profile.chatSlug,
    },
    process.env.JWT_SECRET,
    { expiresIn: process.env.VISITOR_TOKEN_EXPIRES_IN || '30d' }
  );
}

function publicUser(row) {
  const data = {
    id: row.id,
    username: row.username,
    role: row.role,
    status: row.status,
    remark: row.remark,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (row.role === 'user') {
    data.seatQuota = row.seat_quota;
    data.balanceUsdt = Number(row.balance_usdt || 0);
    data.balanceCny = Number(row.balance_cny || 0);
    data.csNickname = row.cs_nickname || '';
    data.csAvatar = publicAvatar(row.cs_avatar || '');
    data.csAvatarOriginal = publicAvatarOriginal(row.cs_avatar || '');
    data.chatSlug = row.chat_slug || '';
    const ps = getPlanSummary(row);
    data.planCode = ps.planCode;
    data.planName = ps.planName;
    data.planActive = ps.planActive;
    data.planPermanent = ps.planPermanent;
    data.planExpiresAt = ps.planExpiresAt;
  }
  return data;
}

function getBearer(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7);
  // 兼容第三方嵌入页面把 "Bearer " 脱敏成 "***" 前缀的情况
  const masked = header.replace(/^[*xX\s]+/, '').trim();
  if (masked && masked.split('.').length === 3) return masked;
  return header.trim();
}

// 一键踢下线：TEAM_AGENT_TOKEN_MIN_IAT（Unix 秒）。一级团队(role=user)与坐席(agent)的 token
// 若 iat 早于该时间则视为失效；super_admin 与访客(visitor)不受影响。以后再踢只需更新该值并重启。
function isTeamOrAgentTokenRevoked(payload, dbRole) {
  const minIat = Number(process.env.TEAM_AGENT_TOKEN_MIN_IAT || 0);
  if (!Number.isFinite(minIat) || minIat <= 0) return false;
  if (!payload || payload.typ === 'visitor') return false;
  const isAgent = payload.typ === 'agent';
  const isTeam = !isAgent && dbRole === 'user';
  if (!isAgent && !isTeam) return false;
  const iat = Number(payload.iat);
  if (!Number.isFinite(iat)) return true;
  return iat < minIat;
}

async function required(req, res, next) {
  const token = getBearer(req);
  if (!token) {
    return res.status(401).json({ code: 401, message: '未登录' });
  }
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    if (payload.typ === 'agent') {
      const { rows } = await pool.query(
        `SELECT a.*, u.status AS team_status, u.plan_code AS team_plan_code, u.plan_expires_at AS team_plan_expires_at
           FROM agents a
           JOIN users u ON u.id = a.team_id
          WHERE a.id = $1`,
        [payload.sub]
      );
      const agent = rows[0];
      if (!agent) return res.status(401).json({ code: 401, message: '登录已失效' });
      if (agent.status !== 'enabled' || agent.team_status !== 'enabled') {
        return res.status(403).json({ code: 403, message: '账号已停用' });
      }
      if (!isTeamPlanActive({ role: 'user', plan_code: agent.team_plan_code, plan_expires_at: agent.team_plan_expires_at })) {
        return res.status(403).json({ code: 40301, message: '所属团队套餐未开通或已到期' });
      }
      if (isTeamOrAgentTokenRevoked(payload)) {
        return res.status(401).json({ code: 401, message: '登录已失效' });
      }
      req.actorType = 'agent';
      req.agent = agent;
      req.agentId = agent.id;
      req.teamId = agent.team_id;
      return next();
    }
    if (payload.typ === 'visitor') {
      return res.status(401).json({ code: 401, message: '登录已失效' });
    }
    const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [payload.sub]);
    const user = rows[0];
    if (!user) {
      return res.status(401).json({ code: 401, message: '登录已失效' });
    }
    if (user.status !== 'enabled') {
      return res.status(403).json({ code: 403, message: '账号已停用' });
    }
    if (isTeamOrAgentTokenRevoked(payload, user.role)) {
      return res.status(401).json({ code: 401, message: '登录已失效' });
    }
    req.actorType = user.role === 'user' ? 'team' : user.role;
    req.user = user;
    if (user.role === 'user') req.teamId = user.id;
    next();
  } catch {
    return res.status(401).json({ code: 401, message: '登录已失效' });
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (req.actorType === 'agent') {
      if (!roles.includes('agent')) {
        return res.status(403).json({ code: 403, message: '没有权限' });
      }
      return next();
    }
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ code: 403, message: '没有权限' });
    }
    next();
  };
}

async function requireVisitor(req, res, next) {
  const token = getBearer(req);
  if (!token) {
    return res.status(401).json({ code: 401, message: '未登录' });
  }
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    if (payload.typ !== 'visitor') {
      return res.status(401).json({ code: 401, message: '登录已失效' });
    }
    const visitorRes = await pool.query('SELECT * FROM visitors WHERE id = $1', [payload.sub]);
    const visitor = visitorRes.rows[0];
    if (!visitor) return res.status(401).json({ code: 401, message: '登录已失效' });
    const convRes = await pool.query('SELECT * FROM conversations WHERE id = $1 AND visitor_id = $2', [
      payload.conversationId,
      visitor.id,
    ]);
    const conversation = convRes.rows[0];
    if (!conversation) return res.status(401).json({ code: 401, message: '登录已失效' });
    req.actorType = 'visitor';
    req.visitor = visitor;
    req.conversation = conversation;
    req.visitorPayload = payload;
    next();
  } catch {
    return res.status(401).json({ code: 401, message: '登录已失效' });
  }
}

module.exports = {
  signToken,
  signAgentToken,
  signVisitorToken,
  publicUser,
  getBearer,
  required,
  requireRole,
  requireVisitor,
  isTeamOrAgentTokenRevoked,
};
