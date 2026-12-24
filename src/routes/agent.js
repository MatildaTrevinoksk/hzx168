const express = require('express');
const bcrypt = require('bcrypt');
const multer = require('multer');
const { pool } = require('../db/pool');
const { required, requireRole, signAgentToken } = require('../middleware/auth');
const { isTeamPlanActive } = require('../lib/plan');
const {
  agentPublicProfile,
  publicAgent,
  publicAgentResolved,
  withAgentDomain,
  collectSplashUpdates,
  collectWelcomeUpdates,
  collectServiceHoursUpdates,
  MSG_TYPES,
  serializeMessage,
  conversationForStaff,
  visibleEntryUrl,
  getOwnEntryDomains,
  listConversations,
  listMessages,
  insertMessage,
  setConversationClosed,
  hideConversationForStaff,
  hideAllConversationsForStaff,
  prepareMessageContent,
  recallMessage,
  markStaffRead,
  upsertRemark,
  saveUploadFile,
  listIpBlacklist,
  addIpBlacklist,
  removeIpBlacklist,
} = require('../lib/cs');
const { normalizeIp, isValidIp, getClientIp, lookupGeo } = require('../lib/geo');
const { broadcast, isVisitorOnline } = require('../ws');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 200 * 1024 * 1024 } });

function staff(req) {
  return { actorType: 'agent', teamId: req.teamId, agentId: req.agent.id, actorId: req.agent.id };
}

router.post('/login', async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ code: 400, message: '请输入用户名和密码' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT a.*, u.status AS team_status, u.plan_code AS team_plan_code, u.plan_expires_at AS team_plan_expires_at
         FROM agents a
         JOIN users u ON u.id = a.team_id
        WHERE a.username = $1`,
      [username]
    );
    const agent = rows[0];
    if (!agent || !(await bcrypt.compare(password, agent.password_hash))) {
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
      data: { token: signAgentToken(saved), agent: { ...(await publicAgentResolved(saved)), ...agentPublicProfile(await withAgentDomain(saved)) } },
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ code: 500, message: '登录失败' });
  }
});

router.get('/me', required, requireRole('agent'), async (req, res) => {
  const agent = await withAgentDomain(req.agent);
  res.json({
    code: 0,
    data: { ...publicAgent(agent), ...agentPublicProfile(agent) },
  });
});

router.patch('/profile', required, requireRole('agent'), async (req, res) => {
  const csNickname = req.body && req.body.csNickname;
  const csAvatar = req.body && req.body.csAvatar;
  const fields = [];
  const params = [];
  if (csNickname !== undefined) {
    if (typeof csNickname !== 'string' || csNickname.length > 32) {
      return res.status(400).json({ code: 400, message: '对外昵称需不超过 32 字' });
    }
    params.push(csNickname.trim());
    fields.push(`cs_nickname = $${params.length}`);
  }
  if (csAvatar !== undefined) {
    if (typeof csAvatar !== 'string' || csAvatar.length > 500) {
      return res.status(400).json({ code: 400, message: '头像地址不正确' });
    }
    params.push(csAvatar);
    fields.push(`cs_avatar = $${params.length}`);
  }
  const splashError = collectSplashUpdates(req.body, fields, params);
  if (splashError) return res.status(400).json({ code: 400, message: splashError });
  const welcomeError = collectWelcomeUpdates(req.body, fields, params);
  if (welcomeError) return res.status(400).json({ code: 400, message: welcomeError });
  const hoursError = collectServiceHoursUpdates(req.body, fields, params);
  if (hoursError) return res.status(400).json({ code: 400, message: hoursError });
  if (!fields.length) return res.status(400).json({ code: 400, message: '没有需要更新的内容' });
  params.push(req.agent.id);
  const { rows } = await pool.query(
    `UPDATE agents SET ${fields.join(', ')}, updated_at = NOW() WHERE id = $${params.length} RETURNING *`,
    params
  );
  req.agent = rows[0];
  const agent = await withAgentDomain(req.agent);
  res.json({ code: 0, message: '已更新', data: { ...publicAgent(agent), ...agentPublicProfile(agent) } });
});

router.get('/conversations', required, requireRole('agent'), async (req, res) => {
  const keyword = typeof req.query.keyword === 'string' ? req.query.keyword.trim() : '';
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));
  try {
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const data = await listConversations({
      teamId: req.teamId,
      agentId: req.agent.id,
      actorType: 'agent',
      actorId: req.agent.id,
      keyword,
      page,
      pageSize,
      status,
    });
    data.list = data.list.map((item) => ({ ...item, visitorOnline: isVisitorOnline(item.id) }));
    res.json({ code: 0, data });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '获取会话失败' });
  }
});

router.get('/conversations/:id', required, requireRole('agent'), async (req, res) => {
  const conv = await conversationForStaff(Number(req.params.id), staff(req));
  if (!conv) return res.status(404).json({ code: 404, message: '会话不存在' });
  await markStaffRead(conv.id);
  res.json({
    code: 0,
    data: {
      id: conv.id,
      ownerType: conv.owner_type,
      ownerId: conv.owner_id,
      teamId: conv.team_id,
      visitorId: conv.visitor_id,
      visitorPublicId: conv.visitor_public_id,
      ip: conv.ip || '',
      province: conv.province || '',
      city: conv.city || '',
      deviceModel: conv.device_model || '',
      deviceType: conv.device_type || '',
      deviceOs: conv.device_os || '',
      deviceBrowser: conv.device_browser || '',
      entryUrl: visibleEntryUrl(conv.entry_url),
      remark: conv.remark || '',
      remarkUpdatedAt: conv.remark_updated_at || null,
      reservedName: conv.reserved_name || '',
      reservedPhone: conv.reserved_phone || '',
      reservedAt: conv.reserved_at || null,
      lastMessageAt: conv.last_message_at,
      closedAt: conv.closed_at || null,
      createdAt: conv.created_at,
      visitorOnline: isVisitorOnline(conv.id),
    },
  });
});

router.get('/conversations/:id/messages', required, requireRole('agent'), async (req, res) => {
  const conv = await conversationForStaff(Number(req.params.id), staff(req));
  if (!conv) return res.status(404).json({ code: 404, message: '会话不存在' });
  const beforeId = req.query.beforeId ? Number(req.query.beforeId) : undefined;
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  await markStaffRead(conv.id);
  const list = await listMessages(conv.id, { beforeId, limit, forVisitor: false });
  res.json({ code: 0, data: { list } });
});

router.post('/conversations/:id/messages', required, requireRole('agent'), async (req, res) => {
  const conv = await conversationForStaff(Number(req.params.id), staff(req));
  if (!conv) return res.status(404).json({ code: 404, message: '会话不存在' });
  const type = (req.body && req.body.type) || 'text';
  const prepared = prepareMessageContent(type, req.body || {});
  if (prepared.error) return res.status(400).json({ code: 400, message: prepared.error });
  const row = await insertMessage({
    conversationId: conv.id,
    senderType: 'agent',
    senderId: req.agent.id,
    msgType: type,
    content: prepared.content,
  });
  const data = serializeMessage(row, { forVisitor: false });
  broadcast(conv, { event: 'message', data });
  res.status(201).json({ code: 0, data });
});

router.post('/messages/:id/recall', required, requireRole('agent'), async (req, res) => {
  const result = await recallMessage(Number(req.params.id), staff(req));
  if (result.error) return res.status(result.error).json({ code: result.error, message: result.message });
  broadcast(result.conversation, { event: 'messageRecalled', data: { id: result.message.id, conversationId: result.message.conversation_id } });
  res.json({ code: 0, message: '已撤回', data: serializeMessage(result.message, { forVisitor: false }) });
});

router.patch('/conversations/:id/remark', required, requireRole('agent'), async (req, res) => {
  const conv = await conversationForStaff(Number(req.params.id), staff(req));
  if (!conv) return res.status(404).json({ code: 404, message: '会话不存在' });
  const remark = req.body && req.body.remark;
  if (typeof remark !== 'string' || remark.length > 200) {
    return res.status(400).json({ code: 400, message: '备注需为不超过 200 字的文本' });
  }
  const row = await upsertRemark({
    visitorId: conv.visitor_id,
    teamId: conv.team_id,
    remark,
    actorType: 'agent',
    actorId: req.agent.id,
  });
  res.json({ code: 0, message: '备注已更新', data: { remark: row.remark, updatedAt: row.updated_at, reservedName: row.reserved_name || '', reservedPhone: row.reserved_phone || '', reservedAt: row.reserved_at || null } });
});

router.post('/conversations/:id/close', required, requireRole('agent'), async (req, res) => {
  const conv = await conversationForStaff(Number(req.params.id), staff(req));
  if (!conv) return res.status(404).json({ code: 404, message: '会话不存在' });
  const row = await setConversationClosed(conv.id, true);
  broadcast(conv, { event: 'conversationUpdated', data: { id: conv.id, conversationId: conv.id, closedAt: row.closed_at } });
  res.json({ code: 0, message: '对话已关闭', data: { id: conv.id, closedAt: row.closed_at } });
});

router.post('/conversations/:id/reopen', required, requireRole('agent'), async (req, res) => {
  const conv = await conversationForStaff(Number(req.params.id), staff(req));
  if (!conv) return res.status(404).json({ code: 404, message: '会话不存在' });
  const row = await setConversationClosed(conv.id, false);
  broadcast(conv, { event: 'conversationUpdated', data: { id: conv.id, conversationId: conv.id, closedAt: null } });
  res.json({ code: 0, message: '对话已重新打开', data: { id: conv.id, closedAt: row.closed_at || null } });
});

// 全部结束：清空当前登录客服自己的会话列表（等同于对该客服逐条删除）
router.post('/conversations/end-all', required, requireRole('agent'), async (req, res) => {
  if (req.actorType !== 'agent' || !req.agent) {
    return res.status(403).json({ code: 403, message: '没有权限' });
  }
  try {
    const hidden = await hideAllConversationsForStaff({
      teamId: req.teamId,
      agentId: req.agent.id,
      actorType: 'agent',
      actorId: req.agent.id,
    });
    res.json({ code: 0, message: '已清空会话列表', data: { hidden } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '全部结束失败' });
  }
});

router.delete('/conversations/:id', required, requireRole('agent'), async (req, res) => {
  const conv = await conversationForStaff(Number(req.params.id), staff(req));
  if (!conv) return res.status(404).json({ code: 404, message: '会话不存在' });
  await hideConversationForStaff(conv.id, 'agent', req.agent.id);
  res.json({ code: 0, message: '已从列表移除', data: { hidden: true, conversationId: conv.id } });
});

router.post('/upload', required, requireRole('agent'), upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ code: 400, message: '请选择文件' });
  const saved = await saveUploadFile(req.file);
  if (saved.error) return res.status(400).json({ code: 400, message: saved.error });
  res.json({ code: 0, data: { type: saved.kind, url: saved.publicUrl, path: saved.url, thumbUrl: saved.thumbUrl, displayUrl: saved.displayUrl, originalUrl: saved.originalUrl, name: saved.name, size: saved.size, ext: saved.ext } });
});


router.get('/ip-blacklist', required, requireRole('agent'), async (req, res) => {
  const list = await listIpBlacklist(req.teamId);
  res.json({ code: 0, data: { list } });
});

router.post('/ip-blacklist', required, requireRole('agent'), async (req, res) => {
  const ip = normalizeIp(req.body && req.body.ip);
  const reason = typeof (req.body && req.body.reason) === 'string' ? req.body.reason.trim() : '';
  if (!isValidIp(ip)) {
    return res.status(400).json({ code: 400, message: 'IP 地址不正确' });
  }
  if (reason.length > 200) {
    return res.status(400).json({ code: 400, message: '原因需不超过 200 字' });
  }
  const item = await addIpBlacklist({
    teamId: req.teamId,
    ip,
    reason,
    actorType: 'agent',
    actorId: req.agent.id,
  });
  res.status(201).json({ code: 0, message: '已拉黑', data: item });
});

router.delete('/ip-blacklist/:id', required, requireRole('agent'), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ code: 400, message: '参数不正确' });
  const row = await removeIpBlacklist(req.teamId, id);
  if (!row) return res.status(404).json({ code: 404, message: '记录不存在' });
  res.json({ code: 0, message: '已取消拉黑' });
});

const deployAgentRoutes = require('./deploy-agent');
router.use(deployAgentRoutes);

module.exports = router;

