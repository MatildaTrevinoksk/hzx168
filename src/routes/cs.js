const express = require('express');
const multer = require('multer');
const { pool } = require('../db/pool');
const { signVisitorToken, requireVisitor, getBearer } = require('../middleware/auth');
const {
  getChannelBySlug,
  getChannelByHost,
  publicChannelView,
  touchVisitorDevice,
  getOrCreateConversation,
  rememberEntryUrl,
  sendWelcomeMessages,
  sendWelcomeIfNeeded,
  listMessages,
  insertMessage,
  markVisitorRead,
  MSG_TYPES,
  serializeMessage,
  saveUploadFile,
  uniqueVisitorPublicId,
  isIpBlocked,
  normalizeReservedName,
  normalizeReservedPhone,
  publicReserve,
  getVisitorReserve,
  saveVisitorReserve,
} = require('../lib/cs');
const net = require('net');
const { getClientIp, isValidIp, isPrivateIp, isTrustedProxyIp, lookupGeo } = require('../lib/geo');
const { broadcast } = require('../ws');

async function rejectIfBlocked(req, res, teamId) {
  const ip = getClientIp(req);
  if (ip && (await isIpBlocked(teamId, ip))) {
    res.status(403).json({ code: 403, message: '暂时无法使用客服' });
    return true;
  }
  return false;
}

function rejectIfOffline(res, channel) {
  const view = publicChannelView(channel.profile);
  if (view.online) return false;
  res.status(403).json({
    code: 403,
    message: `当前不在服务时间，服务时间为 ${view.serviceStart}-${view.serviceEnd}`,
    data: view,
  });
  return true;
}

function rejectIfClosed(res, conversation) {
  if (!conversation || !conversation.closed_at) return false;
  res.status(403).json({
    code: 403,
    message: '对话已关闭',
    data: { closedAt: conversation.closed_at },
  });
  return true;
}

async function visitorFromToken(existingToken) {
  if (!existingToken || typeof existingToken !== 'string') return null;
  try {
    const jwt = require('jsonwebtoken');
    const payload = jwt.verify(existingToken, process.env.JWT_SECRET);
    if (payload.typ !== 'visitor') return null;
    const found = await pool.query('SELECT * FROM visitors WHERE id = $1', [payload.sub]);
    return found.rows[0] || null;
  } catch {
    return null;
  }
}

function requestVisitorToken(req) {
  const bodyToken = req.body && typeof req.body.visitorToken === 'string' ? req.body.visitorToken : '';
  const queryToken = req.query && typeof req.query.visitorToken === 'string' ? req.query.visitorToken : '';
  return bodyToken || queryToken || getBearer(req) || '';
}

function ipv6Prefix64(ip) {
  if (!net.isIPv6(ip)) return '';
  const halves = ip.toLowerCase().split('::');
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length > 1 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = Math.max(0, 8 - left.length - right.length);
  const full = [...left, ...Array(missing).fill('0'), ...right].slice(0, 8);
  return full.slice(0, 4).map((p) => p.padStart(4, '0')).join(':');
}

async function touchVisitorGeo(visitor, req) {
  const ip = getClientIp(req);
  if (!ip || !isValidIp(ip)) return visitor;
  const incomingPublic = !isPrivateIp(ip) && !isTrustedProxyIp(ip);
  const prevIp = (visitor.ip || '').trim();
  const prevPublic = Boolean(prevIp) && isValidIp(prevIp) && !isPrivateIp(prevIp) && !isTrustedProxyIp(prevIp);

  // Never overwrite a real visitor IP with a private or proxy IP
  if (!incomingPublic && prevPublic) return visitor;

  // Keep IP stable when mobile dual-stack bounces IPv4 <-> IPv6 or rotates IPv6 /64 privacy address
  let keepPrevIp = false;
  if (prevPublic && incomingPublic) {
    if (net.isIPv4(prevIp) && net.isIPv6(ip)) {
      keepPrevIp = true;
    } else if (net.isIPv6(prevIp) && net.isIPv6(ip) && ipv6Prefix64(prevIp) === ipv6Prefix64(ip)) {
      keepPrevIp = true;
    }
  }

  const targetIp = keepPrevIp ? prevIp : ip;
  const geo = await lookupGeo(targetIp);
  const { rows } = await pool.query(
    `UPDATE visitors
        SET ip = $1,
            province = CASE WHEN $2 = '' THEN province ELSE $2 END,
            city = CASE WHEN $3 = '' THEN city ELSE $3 END
      WHERE id = $4
      RETURNING *`,
    [geo.ip || targetIp, geo.province, geo.city, visitor.id]
  );
  return rows[0] || visitor;
}

const router = express.Router();
router.use((req, res, next) => {
  res.set('Accept-CH', 'Sec-CH-UA, Sec-CH-UA-Model, Sec-CH-UA-Platform, Sec-CH-UA-Platform-Version, Sec-CH-UA-Mobile');
  next();
});
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 200 * 1024 * 1024 } });

router.get('/webrtc-config', (req, res) => {
  const turnUrl = String(process.env.WEBRTC_TURN_URL || '').trim();
  const turnUser = String(process.env.WEBRTC_TURN_USERNAME || '').trim();
  const turnPass = String(process.env.WEBRTC_TURN_PASSWORD || '').trim();
  const iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.qq.com:3478' },
  ];
  if (turnUrl) {
    const urls = [turnUrl];
    if (!/[?&]transport=/.test(turnUrl)) {
      urls.push(turnUrl + (turnUrl.includes('?') ? '&' : '?') + 'transport=udp');
      urls.push(turnUrl + (turnUrl.includes('?') ? '&' : '?') + 'transport=tcp');
    }
    for (const u of urls) {
      const turn = { urls: u };
      if (turnUser) turn.username = turnUser;
      if (turnPass) turn.credential = turnPass;
      iceServers.push(turn);
    }
  }
  res.json({ code: 0, data: { iceServers } });
});

router.get('/by-host', async (req, res) => {
  const channel = await getChannelByHost(req);
  if (!channel) {
    return res.status(404).json({ code: 404, message: '客服不存在或已停用' });
  }
  res.json({ code: 0, data: publicChannelView(channel.profile) });
});

router.get('/:slug', async (req, res) => {
  const channel = await getChannelBySlug(req.params.slug, req);
  if (!channel) return res.status(404).json({ code: 404, message: '客服不存在或已停用' });
  res.json({
    code: 0,
    data: publicChannelView(channel.profile),
  });
});

router.get('/:slug/reserve', async (req, res) => {
  const channel = await getChannelBySlug(req.params.slug, req);
  if (!channel) return res.status(404).json({ code: 404, message: '客服不存在或已停用' });
  if (await rejectIfBlocked(req, res, channel.teamId)) return;
  const visitor = await visitorFromToken(requestVisitorToken(req));
  const view = publicChannelView(channel.profile);
  if (!visitor) {
    return res.json({ code: 0, data: { ...publicReserve(null), profile: view } });
  }
  const row = await getVisitorReserve(visitor.id, channel.teamId);
  res.json({
    code: 0,
    data: {
      ...publicReserve(row),
      visitorPublicId: visitor.public_id,
      profile: view,
    },
  });
});

router.post('/:slug/reserve', async (req, res) => {
  const channel = await getChannelBySlug(req.params.slug, req);
  if (!channel) return res.status(404).json({ code: 404, message: '客服不存在或已停用' });
  if (await rejectIfBlocked(req, res, channel.teamId)) return;
  const view = publicChannelView(channel.profile);
  if (view.online) {
    return res.status(400).json({ code: 400, message: '当前在服务时间，请直接对话', data: { profile: view } });
  }
  const name = normalizeReservedName(req.body && req.body.name);
  const phone = normalizeReservedPhone(req.body && req.body.phone);
  if (!name) return res.status(400).json({ code: 400, message: '请填写 2-20 字姓名' });
  if (!phone) return res.status(400).json({ code: 400, message: '请填写有效的大陆 11 位手机号' });

  let visitor = await visitorFromToken(requestVisitorToken(req));
  if (!visitor) {
    const publicId = await uniqueVisitorPublicId();
    const inserted = await pool.query('INSERT INTO visitors (public_id) VALUES ($1) RETURNING *', [publicId]);
    visitor = inserted.rows[0];
  }
  visitor = await touchVisitorGeo(visitor, req);
  visitor = await touchVisitorDevice(visitor, req);

  let { conversation } = await getOrCreateConversation({
    ownerType: channel.ownerType,
    ownerId: channel.owner.id,
    teamId: channel.teamId,
    visitorId: visitor.id,
  });
  conversation = await rememberEntryUrl(conversation, req);
  const row = await saveVisitorReserve({
    visitorId: visitor.id,
    teamId: channel.teamId,
    name,
    phone,
    conversationId: conversation.id,
  });
  const token = signVisitorToken(visitor, conversation, channel);
  res.json({
    code: 0,
    message: '已预留',
    data: {
      token,
      conversationId: conversation.id,
      visitorPublicId: visitor.public_id,
      ...publicReserve(row),
      profile: view,
    },
  });
});

router.post('/:slug/session', async (req, res) => {
  const channel = await getChannelBySlug(req.params.slug, req);
  if (!channel) return res.status(404).json({ code: 404, message: '客服不存在或已停用' });
  if (await rejectIfBlocked(req, res, channel.teamId)) return;
  if (rejectIfOffline(res, channel)) return;

  let visitor = await visitorFromToken(requestVisitorToken(req));
  if (!visitor) {
    const publicId = await uniqueVisitorPublicId();
    const inserted = await pool.query('INSERT INTO visitors (public_id) VALUES ($1) RETURNING *', [publicId]);
    visitor = inserted.rows[0];
  }
  visitor = await touchVisitorGeo(visitor, req);
  visitor = await touchVisitorDevice(visitor, req);

  let { conversation } = await getOrCreateConversation({
    ownerType: channel.ownerType,
    ownerId: channel.owner.id,
    teamId: channel.teamId,
    visitorId: visitor.id,
  });
  conversation = await rememberEntryUrl(conversation, req);
  const welcomeRows = await sendWelcomeIfNeeded(conversation, channel.owner);
  for (const row of welcomeRows) {
    broadcast(conversation, { event: 'message', data: serializeMessage(row) });
  }
  const token = signVisitorToken(visitor, conversation, channel);
  const messages = await listMessages(conversation.id, { limit: 50, forVisitor: true });
  res.json({
    code: 0,
    data: {
      token,
      conversationId: conversation.id,
      visitorPublicId: visitor.public_id,
      closedAt: conversation.closed_at || null,
      profile: publicChannelView(channel.profile),
      messages,
    },
  });
});

router.get('/:slug/messages', requireVisitor, async (req, res) => {
  const channel = await getChannelBySlug(req.params.slug, req);
  if (!channel || req.visitorPayload.slug !== req.params.slug) {
    return res.status(404).json({ code: 404, message: '客服不存在或已停用' });
  }
  if (await rejectIfBlocked(req, res, channel.teamId)) return;
  const beforeId = req.query.beforeId ? Number(req.query.beforeId) : undefined;
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  const list = await listMessages(req.conversation.id, { beforeId, limit, forVisitor: true });
  res.json({ code: 0, data: { list } });
});

router.post('/:slug/messages', requireVisitor, async (req, res) => {
  const channel = await getChannelBySlug(req.params.slug, req);
  if (!channel || req.visitorPayload.slug !== req.params.slug) {
    return res.status(404).json({ code: 404, message: '客服不存在或已停用' });
  }
  if (await rejectIfBlocked(req, res, channel.teamId)) return;
  if (rejectIfOffline(res, channel)) return;
  if (rejectIfClosed(res, req.conversation)) return;
  const type = (req.body && req.body.type) || 'text';
  const content = req.body && req.body.content;
  if (!MSG_TYPES.includes(type) || typeof content !== 'string' || !content.trim()) {
    return res.status(400).json({ code: 400, message: '消息内容不正确' });
  }
  if ((type === 'text' || type === 'emoji') && content.length > 2000) {
    return res.status(400).json({ code: 400, message: '消息过长' });
  }
  const row = await insertMessage({
    conversationId: req.conversation.id,
    senderType: 'visitor',
    senderId: req.visitor.id,
    msgType: type,
    content: content.trim(),
  });
  const staffView = serializeMessage(row, { forVisitor: false });
  const visitorView = serializeMessage(row, { forVisitor: true });
  broadcast(req.conversation, { event: 'message', data: staffView });
  res.status(201).json({ code: 0, data: visitorView });
});

router.post('/:slug/read', requireVisitor, async (req, res) => {
  if (await rejectIfBlocked(req, res, req.conversation.team_id)) return;
  const upToId = Number(req.body && req.body.upToId);
  if (!Number.isInteger(upToId)) {
    return res.status(400).json({ code: 400, message: '参数不正确' });
  }
  const rows = await markVisitorRead(req.conversation.id, upToId);
  if (rows.length) {
    broadcast(req.conversation, {
      event: 'read',
      data: {
        conversationId: req.conversation.id,
        ids: rows.map((r) => r.id),
        visitorReadAt: rows[0].visitor_read_at,
      },
    });
  }
  res.json({ code: 0, data: { ids: rows.map((r) => r.id) } });
});

router.post('/:slug/upload', requireVisitor, upload.single('file'), async (req, res) => {
  if (await rejectIfBlocked(req, res, req.conversation.team_id)) return;
  const channel = await getChannelBySlug(req.params.slug, req);
  if (!channel || req.visitorPayload.slug !== req.params.slug) {
    return res.status(404).json({ code: 404, message: '客服不存在或已停用' });
  }
  if (rejectIfOffline(res, channel)) return;
  if (rejectIfClosed(res, req.conversation)) return;
  if (!req.file) return res.status(400).json({ code: 400, message: '请选择文件' });
  const saved = await saveUploadFile(req.file);
  if (saved.error) return res.status(400).json({ code: 400, message: saved.error });
  res.json({ code: 0, data: { type: saved.kind, url: saved.publicUrl, path: saved.url, thumbUrl: saved.thumbUrl, displayUrl: saved.displayUrl, originalUrl: saved.originalUrl, name: saved.name, size: saved.size, ext: saved.ext } });
});

module.exports = router;
