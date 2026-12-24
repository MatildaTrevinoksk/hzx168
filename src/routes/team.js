const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcrypt');
const multer = require('multer');
const { pool } = require('../db/pool');
const { required, requireRole, publicUser } = require('../middleware/auth');
const { requirePaidPlan } = require('../lib/plan');
const {
  teamPublicProfileResolved,
  publicAgent,
  publicAgentsResolved,
  publicAgentResolved,
  listTeamDomains,
  assignTeamDomain,
  collectSplashUpdates,
  collectWelcomeUpdates,
  collectServiceHoursUpdates,
  MSG_TYPES,
  serializeMessage,
  countEnabledAgents,
  canCreateSeat,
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
const { normalizeIp, isValidIp } = require('../lib/geo');
const { broadcast, isAgentOnline, isVisitorOnline, closeAgentSockets } = require('../ws');

const domainPool = require('../lib/domain-pool');
const router = express.Router();

function newOperatorCode() {
  return crypto.randomBytes(9).toString('base64url');
}
router.use(required, requireRole('user'));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 200 * 1024 * 1024 } });

function staff(req) {
  return { actorType: 'team', teamId: req.user.id, actorId: req.user.id };
}

function validUsername(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_]{3,32}$/.test(value);
}

function validPassword(value) {
  return typeof value === 'string' && value.length >= 6 && value.length <= 64;
}

function validName(value) {
  return typeof value === 'string' && value.trim().length >= 1 && value.trim().length <= 32;
}

router.get('/profile', async (req, res) => {
  const enabledCount = await countEnabledAgents(req.user.id);
  const profile = await teamPublicProfileResolved(req.user);
  res.json({
    code: 0,
    data: {
      ...publicUser(req.user),
      ...profile,
      enabledAgentCount: enabledCount,
    },
  });
});

router.patch('/profile', async (req, res) => {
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
  if (!fields.length) {
    return res.status(400).json({ code: 400, message: '没有需要更新的内容' });
  }
  params.push(req.user.id);
  const { rows } = await pool.query(
    `UPDATE users SET ${fields.join(', ')}, updated_at = NOW() WHERE id = $${params.length} RETURNING *`,
    params
  );
  req.user = rows[0];
  const enabledCount = await countEnabledAgents(req.user.id);
  res.json({
    code: 0,
    message: '已更新',
    data: { ...publicUser(req.user), ...(await teamPublicProfileResolved(req.user)), enabledAgentCount: enabledCount },
  });
});

// 免费档位仅允许查看/修改基本资料、微信域名检测与套餐充值；对话、客服与域名需开通 2666U/月 套餐
router.use(requirePaidPlan);

router.get('/agents', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT * FROM agents WHERE team_id = $1 ORDER BY created_at DESC`,
    [req.user.id]
  );
  res.json({
    code: 0,
    data: {
      list: (await publicAgentsResolved(rows)).map((row) => ({ ...row, loggedIn: isAgentOnline(row.id) })),
      seatQuota: req.user.seat_quota,
      enabledAgentCount: rows.filter((r) => r.status === 'enabled').length,
    },
  });
});

router.post('/agents', async (req, res) => {
  const { username, password, name } = req.body || {};
  if (!validUsername(username)) {
    return res.status(400).json({ code: 400, message: '登录账号需为 3-32 位字母、数字或下划线' });
  }
  if (!validPassword(password)) {
    return res.status(400).json({ code: 400, message: '密码长度需为 6-64 位' });
  }
  if (!validName(name)) {
    return res.status(400).json({ code: 400, message: '客服昵称需为 1-32 字' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const teamRes = await client.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [req.user.id]);
    const team = teamRes.rows[0];
    const enabledCount = await countEnabledAgents(team.id, client);
    if (!canCreateSeat(team.seat_quota, enabledCount)) {
      await client.query('ROLLBACK');
      const msg = team.seat_quota === -1 ? '当前未开通客服坐席' : '已达到可开通的坐席数量';
      return res.status(400).json({ code: 400, message: msg });
    }
    const takenUser = await client.query('SELECT id FROM users WHERE username = $1', [username]);
    const takenAgent = await client.query('SELECT id FROM agents WHERE username = $1', [username]);
    if (takenUser.rowCount || takenAgent.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ code: 409, message: '登录账号已存在' });
    }
    const hash = await bcrypt.hash(password, 12);
    const { rows } = await client.query(
      `INSERT INTO agents (team_id, username, password_hash, name, chat_slug, operator_code)
       VALUES ($1, $2, $3, $4, $2, $5)
       RETURNING *`,
      [team.id, username, hash, name.trim(), newOperatorCode()]
    );
    await client.query('COMMIT');
    res.status(201).json({ code: 0, message: '客服已创建', data: await publicAgentResolved(rows[0]) });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).json({ code: 500, message: '创建客服失败' });
  } finally {
    client.release();
  }
});

router.patch('/agents/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ code: 400, message: '参数不正确' });
  const name = req.body && req.body.name;
  const enabled = req.body && req.body.enabled;
  const csAvatar = req.body && req.body.csAvatar;
  const csNickname = req.body && req.body.csNickname;
  const fields = [];
  const params = [];
  if (name !== undefined) {
    if (!validName(name)) return res.status(400).json({ code: 400, message: '客服昵称需为 1-32 字' });
    params.push(name.trim());
    fields.push(`name = $${params.length}`);
  }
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
  if (enabled !== undefined) {
    if (typeof enabled !== 'boolean') return res.status(400).json({ code: 400, message: '参数不正确' });
    if (enabled) {
      const current = await pool.query(`SELECT * FROM agents WHERE id = $1 AND team_id = $2`, [id, req.user.id]);
      if (!current.rows[0]) return res.status(404).json({ code: 404, message: '客服不存在' });
      if (current.rows[0].status !== 'enabled') {
        const enabledCount = await countEnabledAgents(req.user.id);
        if (!canCreateSeat(req.user.seat_quota, enabledCount)) {
          return res.status(400).json({ code: 400, message: req.user.seat_quota === -1 ? '当前未开通客服坐席' : '已达到可开通的坐席数量' });
        }
      }
    }
    params.push(enabled ? 'enabled' : 'disabled');
    fields.push(`status = $${params.length}`);
  }
  if (!fields.length) return res.status(400).json({ code: 400, message: '没有需要更新的内容' });
  params.push(id, req.user.id);
  const { rows } = await pool.query(
    `UPDATE agents SET ${fields.join(', ')}, updated_at = NOW()
      WHERE id = $${params.length - 1} AND team_id = $${params.length}
      RETURNING *`,
    params
  );
  if (!rows[0]) return res.status(404).json({ code: 404, message: '客服不存在' });
  if (enabled === false) closeAgentSockets(id);
  res.json({ code: 0, message: '已更新', data: { ...(await publicAgentResolved(rows[0])), loggedIn: isAgentOnline(rows[0].id) } });
});

router.delete('/agents/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ code: 400, message: '参数不正确' });
  const { rows } = await pool.query(
    `DELETE FROM agents WHERE id = $1 AND team_id = $2 RETURNING id`,
    [id, req.user.id]
  );
  if (!rows[0]) return res.status(404).json({ code: 404, message: '客服不存在' });
  closeAgentSockets(id);
  res.json({ code: 0, message: '客服已删除' });
});

router.post('/agents/:id/reset-password', async (req, res) => {
  const id = Number(req.params.id);
  const password = req.body && req.body.password;
  if (!Number.isInteger(id) || !validPassword(password)) {
    return res.status(400).json({ code: 400, message: '密码长度需为 6-64 位' });
  }
  const hash = await bcrypt.hash(password, 12);
  const { rows } = await pool.query(
    `UPDATE agents SET password_hash = $1, updated_at = NOW() WHERE id = $2 AND team_id = $3 RETURNING id`,
    [hash, id, req.user.id]
  );
  if (!rows[0]) return res.status(404).json({ code: 404, message: '客服不存在' });
  res.json({ code: 0, message: '密码已重置' });
});

router.get('/conversations', async (req, res) => {
  const keyword = typeof req.query.keyword === 'string' ? req.query.keyword.trim() : '';
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));
  try {
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const data = await listConversations({
      teamId: req.user.id,
      actorType: 'team',
      actorId: req.user.id,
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

router.get('/conversations/:id', async (req, res) => {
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
      agentName: conv.agent_name || '',
      agentUsername: conv.agent_username || '',
      lastMessageAt: conv.last_message_at,
      closedAt: conv.closed_at || null,
      createdAt: conv.created_at,
      visitorOnline: isVisitorOnline(conv.id),
    },
  });
});

router.get('/conversations/:id/messages', async (req, res) => {
  const conv = await conversationForStaff(Number(req.params.id), staff(req));
  if (!conv) return res.status(404).json({ code: 404, message: '会话不存在' });
  const beforeId = req.query.beforeId ? Number(req.query.beforeId) : undefined;
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  await markStaffRead(conv.id);
  const list = await listMessages(conv.id, { beforeId, limit, forVisitor: false });
  res.json({ code: 0, data: { list } });
});

router.post('/conversations/:id/messages', async (req, res) => {
  const conv = await conversationForStaff(Number(req.params.id), staff(req));
  if (!conv) return res.status(404).json({ code: 404, message: '会话不存在' });
  const type = (req.body && req.body.type) || 'text';
  const prepared = prepareMessageContent(type, req.body || {});
  if (prepared.error) return res.status(400).json({ code: 400, message: prepared.error });
  const row = await insertMessage({
    conversationId: conv.id,
    senderType: 'team',
    senderId: req.user.id,
    msgType: type,
    content: prepared.content,
  });
  const data = serializeMessage(row, { forVisitor: false });
  broadcast(conv, { event: 'message', data });
  res.status(201).json({ code: 0, data });
});

router.post('/messages/:id/recall', async (req, res) => {
  const result = await recallMessage(Number(req.params.id), staff(req));
  if (result.error) return res.status(result.error).json({ code: result.error, message: result.message });
  const payload = { event: 'messageRecalled', data: { id: result.message.id, conversationId: result.message.conversation_id } };
  broadcast(result.conversation, payload);
  res.json({ code: 0, message: '已撤回', data: serializeMessage(result.message, { forVisitor: false }) });
});

router.patch('/conversations/:id/remark', async (req, res) => {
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
    actorType: 'team',
    actorId: req.user.id,
  });
  res.json({ code: 0, message: '备注已更新', data: { remark: row.remark, updatedAt: row.updated_at, reservedName: row.reserved_name || '', reservedPhone: row.reserved_phone || '', reservedAt: row.reserved_at || null } });
});

router.post('/conversations/:id/close', async (req, res) => {
  const conv = await conversationForStaff(Number(req.params.id), staff(req));
  if (!conv) return res.status(404).json({ code: 404, message: '会话不存在' });
  const row = await setConversationClosed(conv.id, true);
  broadcast(conv, { event: 'conversationUpdated', data: { id: conv.id, conversationId: conv.id, closedAt: row.closed_at } });
  res.json({ code: 0, message: '对话已关闭', data: { id: conv.id, closedAt: row.closed_at } });
});

router.post('/conversations/:id/reopen', async (req, res) => {
  const conv = await conversationForStaff(Number(req.params.id), staff(req));
  if (!conv) return res.status(404).json({ code: 404, message: '会话不存在' });
  const row = await setConversationClosed(conv.id, false);
  broadcast(conv, { event: 'conversationUpdated', data: { id: conv.id, conversationId: conv.id, closedAt: null } });
  res.json({ code: 0, message: '对话已重新打开', data: { id: conv.id, closedAt: row.closed_at || null } });
});

// 全部结束：清空当前登录团队账号自己的会话列表（等同于对该账号逐条删除）
router.post('/conversations/end-all', async (req, res) => {
  if (!req.user || req.actorType !== 'team') {
    return res.status(403).json({ code: 403, message: '没有权限' });
  }
  try {
    const hidden = await hideAllConversationsForStaff({
      teamId: req.user.id,
      actorType: 'team',
      actorId: req.user.id,
    });
    res.json({ code: 0, message: '已清空会话列表', data: { hidden } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '全部结束失败' });
  }
});

router.delete('/conversations/:id', async (req, res) => {
  const conv = await conversationForStaff(Number(req.params.id), staff(req));
  if (!conv) return res.status(404).json({ code: 404, message: '会话不存在' });
  await hideConversationForStaff(conv.id, 'team', req.user.id);
  res.json({ code: 0, message: '已从列表移除', data: { hidden: true, conversationId: conv.id } });
});

router.post('/upload', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ code: 400, message: '请选择文件' });
  const saved = await saveUploadFile(req.file);
  if (saved.error) return res.status(400).json({ code: 400, message: saved.error });
  res.json({ code: 0, data: { type: saved.kind, url: saved.publicUrl, path: saved.url, thumbUrl: saved.thumbUrl, displayUrl: saved.displayUrl, originalUrl: saved.originalUrl, name: saved.name, size: saved.size, ext: saved.ext } });
});


router.get('/ip-blacklist', async (req, res) => {
  const list = await listIpBlacklist(req.user.id);
  res.json({ code: 0, data: { list } });
});

router.post('/ip-blacklist', async (req, res) => {
  const ip = normalizeIp(req.body && req.body.ip);
  const reason = typeof (req.body && req.body.reason) === 'string' ? req.body.reason.trim() : '';
  if (!isValidIp(ip)) {
    return res.status(400).json({ code: 400, message: 'IP 地址不正确' });
  }
  if (reason.length > 200) {
    return res.status(400).json({ code: 400, message: '原因需不超过 200 字' });
  }
  const item = await addIpBlacklist({
    teamId: req.user.id,
    ip,
    reason,
    actorType: 'team',
    actorId: req.user.id,
  });
  res.status(201).json({ code: 0, message: '已拉黑', data: item });
});

router.delete('/ip-blacklist/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ code: 400, message: '参数不正确' });
  const row = await removeIpBlacklist(req.user.id, id);
  if (!row) return res.status(404).json({ code: 404, message: '记录不存在' });
  res.json({ code: 0, message: '已取消拉黑' });
});

// 固定链接「下载 HTML」：只能下载本团队自己的固定链接
router.get('/domains/html', async (req, res) => {
  const host = String((req.query && req.query.domain) || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/[/:?#].*$/, '');
  if (!host || !/^[a-z0-9.-]{1,255}$/.test(host)) {
    return res.status(400).json({ code: 400, message: '域名不正确' });
  }
  const { rows } = await pool.query(
    `SELECT d.domain, a.chat_slug, a.status AS agent_status
       FROM team_domains d
       LEFT JOIN agents a ON a.id = d.agent_id
      WHERE d.team_id = $1 AND d.domain = $2`,
    [req.user.id, host]
  );
  const row = rows[0];
  if (!row) return res.status(404).json({ code: 404, message: '固定链接不存在或不属于当前团队' });
  if (!row.chat_slug) return res.status(400).json({ code: 400, message: '该固定链接还没有分配客服，分配后才能下载 HTML' });
  if (row.agent_status !== 'enabled') return res.status(400).json({ code: 400, message: '该固定链接绑定的客服已停用' });
  let html;
  try {
    const htmlExport = require('../lib/html-export');
    html = htmlExport.buildFixedLinkHtml({
      slug: row.chat_slug,
      domain: row.domain,
      origin: htmlExport.resolveExportOrigin(req),
    });
  } catch (err) {
    console.error('[html-export]', err && err.message);
    return res.status(500).json({ code: 500, message: '生成 HTML 失败' });
  }
  const asciiName = `kefu-${row.domain}.html`;
  const utf8Name = encodeURIComponent(`客服-${row.domain}.html`);
  res.set('Content-Type', 'text/html; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${asciiName}"; filename*=UTF-8''${utf8Name}`);
  res.set('Cache-Control', 'no-store');
  res.send(html);
});

router.get('/domains', async (req, res) => {
  const list = await listTeamDomains(req.user.id);
  let agentLinks = [];
  try {
    agentLinks = await domainPool.listAgentLinks(req.user.id);
  } catch (err) {
    console.error('[domain-pool] agent links', err && err.message);
  }
  res.json({ code: 0, data: { list, agentLinks } });
});

router.post('/domains/refresh', async (req, res) => {
  try {
    await domainPool.refreshNow();
  } catch (err) {
    console.error('[domain-pool] refresh', err && err.message);
    return res.status(500).json({ code: 500, message: '检测失败，请稍后再试' });
  }
  const list = await listTeamDomains(req.user.id);
  let agentLinks = [];
  try {
    agentLinks = await domainPool.listAgentLinks(req.user.id);
  } catch (err) {
    console.error('[domain-pool] agent links', err && err.message);
  }
  res.json({ code: 0, data: { list, agentLinks } });
});

router.patch('/domains', async (req, res) => {
  const domain = req.body && req.body.domain;
  const useForTeam = !!(req.body && (req.body.useForTeam || req.body.owner === 'team'));
  const agentId = useForTeam ? null : (req.body ? req.body.agentId : undefined);
  const result = await assignTeamDomain(req.user.id, domain, agentId, { useForTeam });
  if (result.error) return res.status(result.error).json({ code: result.error, message: result.message });
  const message = useForTeam ? '已分配给团队' : (agentId ? '已分配' : '已取消分配');
  res.json({ code: 0, message, data: { list: result.list } });
});


const deployTeamRoutes = require('./deploy-team');
router.use(deployTeamRoutes);

const portalTeamRoutes = require('./portal-team');
router.use(portalTeamRoutes);

module.exports = router;

