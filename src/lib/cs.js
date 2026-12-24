const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { pool } = require('../db/pool');
const { collectDeviceInput } = require('./device');
const image = require('./image');
const { slug } = require('../db/migrate');
const domainPool = require('./domain-pool');
const { isTeamPlanActive } = require('./plan');

const PUBLIC_ORIGIN = (process.env.PUBLIC_ORIGIN || 'https://hzx188.cc').replace(/\/$/, '');
const VISITOR_ORIGIN = (process.env.VISITOR_ORIGIN || 'https://hzx188.cc').replace(/\/$/, '');
const UPLOAD_DIR = process.env.UPLOAD_DIR || '/var/www/huazhixiao/uploads';
const PUBLIC_ID_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function genVisitorPublicId() {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const buf = crypto.randomBytes(5);
    let value = '';
    for (let i = 0; i < 5; i += 1) value += PUBLIC_ID_CHARS[buf[i] % PUBLIC_ID_CHARS.length];
    const hasLetter = /[A-Z]/.test(value);
    const hasDigit = /[0-9]/.test(value);
    if (hasLetter && hasDigit) return value;
  }
  return `A${crypto.randomBytes(3).toString('hex').slice(0, 4).toUpperCase()}`;
}


function chatUrl(chatSlug, domain) {
  if (domain) return `https://${domain}`;
  if (!chatSlug) return '';
  let origin = VISITOR_ORIGIN;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'https:' || u.hostname === '191.124.5.95') origin = PUBLIC_ORIGIN;
  } catch (_) {
    origin = PUBLIC_ORIGIN;
  }
  return `${origin}/c/${chatSlug}`;
}

function operatorUrl(operatorCode) {
  if (!operatorCode) return '';
  return `${PUBLIC_ORIGIN}/hw/${operatorCode}`;
}

function embedCode(chatSlug, domain) {
  const url = chatUrl(chatSlug, domain);
  if (!url) return '';
  return `<iframe src="${url}" style="position:fixed;inset:0;width:100%;height:100%;border:0" allow="microphone; camera; clipboard-read; clipboard-write; autoplay"></iframe>`;
}

function normalizeDomain(value) {
  if (typeof value !== 'string') return '';
  let domain = value.trim().toLowerCase();
  domain = domain.replace(/^https?:\/\//, '');
  domain = domain.replace(/[\/\?#].*$/, '');
  domain = domain.replace(/:\d+$/, '');
  if (domain.startsWith('www.')) domain = domain.slice(4);
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(domain)) {
    return '';
  }
  return domain;
}

function requestHost(req) {
  if (!req || !req.headers) return '';
  const raw = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return normalizeDomain(raw);
}

function isMainHost(host) {
  return !host || host === 'hzx188.cc' || host === 'air666888.cc' || host === 'localhost';
}

function assignedDomainOf(row) {
  if (!row) return '';
  return row.chat_domain || row.domain || '';
}

async function getDomainByAgentId(agentId) {
  if (!agentId) return '';
  const { rows } = await pool.query(`SELECT domain FROM team_domains WHERE agent_id = $1`, [agentId]);
  return rows[0] ? rows[0].domain : '';
}

async function getDomainsByAgentIds(ids) {
  const map = new Map();
  const list = (ids || []).map((id) => Number(id)).filter((id) => Number.isInteger(id));
  if (!list.length) return map;
  const { rows } = await pool.query(
    `SELECT agent_id, domain FROM team_domains WHERE agent_id = ANY($1::int[])`,
    [list]
  );
  for (const row of rows) map.set(row.agent_id, row.domain);
  return map;
}

async function withAgentDomain(agent) {
  if (!agent) return agent;
  let domain = agent.chat_domain;
  if (!domain) domain = await getDomainByAgentId(agent.id);
  if (!domain) {
    try {
      domain = await domainPool.hostForAgent(agent.id);
    } catch (err) {
      console.error('[domain-pool] agent link', err && err.message);
      domain = '';
    }
  }
  return { ...agent, chat_domain: domain || '' };
}

async function publicAgentResolved(agent) {
  return publicAgent(await withAgentDomain(agent));
}

async function publicAgentsResolved(rows) {
  const list = rows || [];
  const map = await getDomainsByAgentIds(list.map((row) => row.id));
  let poolMap = new Map();
  try {
    poolMap = await domainPool.hostsForAgents(list.filter((row) => !map.get(row.id)));
  } catch (err) {
    console.error('[domain-pool] agent links', err && err.message);
  }
  return list.map((row) => publicAgent({
    ...row,
    chat_domain: map.get(row.id) || poolMap.get(row.id) || '',
  }));
}

function publicTeamDomain(row) {
  const assigned = row.agent_id && row.chat_slug;
  return {
    domain: row.domain,
    agentId: row.agent_id || null,
    agentName: row.agent_name || '',
    agentUsername: row.agent_username || '',
    chatSlug: assigned ? row.chat_slug : '',
    chatUrl: assigned ? chatUrl(row.chat_slug, row.domain) : '',
  };
}

async function listTeamDomains(teamId) {
  const { rows } = await pool.query(
    `SELECT d.domain,
            d.agent_id,
            a.name AS agent_name,
            a.username AS agent_username,
            a.chat_slug
       FROM team_domains d
       LEFT JOIN agents a ON a.id = d.agent_id
      WHERE d.team_id = $1
      ORDER BY d.domain`,
    [teamId]
  );
  const legacy = rows.map((row) => ({
    ...publicTeamDomain(row),
    source: 'legacy',
    entryHost: row.domain,
    useForTeam: false,
  }));
  let pooled = [];
  try {
    pooled = await domainPool.listForTeam(teamId);
  } catch (err) {
    console.error('[domain-pool] list', err && err.message);
  }
  return [...legacy, ...pooled];
}

async function assignTeamDomain(teamId, domain, agentId, options = {}) {
  const useForTeam = !!(options && options.useForTeam);
  const host = normalizeDomain(domain);
  if (!host) return { error: 400, message: '域名不正确' };
  const legacyOwned = await pool.query(
    `SELECT 1 FROM team_domains WHERE team_id = $1 AND domain = $2`,
    [teamId, host]
  );
  if (!legacyOwned.rowCount) {
    try {
      if (await domainPool.isPoolDomain(host)) {
        const result = await domainPool.assignForTeam(teamId, host, { agentId, useForTeam });
        if (result.error) return result;
        return { list: await listTeamDomains(teamId) };
      }
    } catch (err) {
      console.error('[domain-pool] assign', err && err.message);
      return { error: 500, message: '分配域名失败' };
    }
  }
  if (useForTeam) return { error: 400, message: '固定域名只能分配给客服' };
  const current = await pool.query(
    `SELECT * FROM team_domains WHERE team_id = $1 AND domain = $2`,
    [teamId, host]
  );
  if (!current.rows[0]) return { error: 404, message: '域名不存在' };
  let nextAgentId = null;
  if (agentId !== undefined && agentId !== null && agentId !== '') {
    nextAgentId = Number(agentId);
    if (!Number.isInteger(nextAgentId)) return { error: 400, message: '参数不正确' };
    const agent = await pool.query(
      `SELECT * FROM agents WHERE id = $1 AND team_id = $2`,
      [nextAgentId, teamId]
    );
    if (!agent.rows[0]) return { error: 404, message: '客服不存在' };
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (nextAgentId) {
      await client.query(
        `UPDATE team_domains
            SET agent_id = NULL, updated_at = NOW()
          WHERE team_id = $1 AND agent_id = $2 AND domain <> $3`,
        [teamId, nextAgentId, host]
      );
    }
    await client.query(
      `UPDATE team_domains
          SET agent_id = $1, updated_at = NOW()
        WHERE team_id = $2 AND domain = $3`,
      [nextAgentId, teamId, host]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  if (nextAgentId) {
    try {
      await domainPool.releaseAgent(nextAgentId);
    } catch (err) {
      console.error('[domain-pool] release agent', err && err.message);
    }
  }
  return { list: await listTeamDomains(teamId) };
}

async function listAdminDomains() {
  const { rows } = await pool.query(
    `SELECT d.id,
            d.domain,
            d.team_id,
            d.agent_id,
            u.username AS team_username,
            a.name AS agent_name,
            a.username AS agent_username,
            a.chat_slug
       FROM team_domains d
       JOIN users u ON u.id = d.team_id
       LEFT JOIN agents a ON a.id = d.agent_id
      ORDER BY d.domain`
  );
  return rows.map((row) => ({
    id: row.id,
    domain: row.domain,
    teamId: row.team_id,
    teamUsername: row.team_username,
    ...publicTeamDomain(row),
  }));
}

async function allocateTeamDomain(domain, teamId) {
  const host = normalizeDomain(domain);
  if (!host) return { error: 400, message: '域名不正确' };
  const team = await pool.query(
    `SELECT * FROM users WHERE id = $1 AND role = 'user'`,
    [teamId]
  );
  if (!team.rows[0]) return { error: 404, message: '团队不存在' };
  try {
    await pool.query(
      `INSERT INTO team_domains (team_id, domain) VALUES ($1, $2)`,
      [teamId, host]
    );
  } catch (err) {
    if (err && err.code === '23505') return { error: 400, message: '该域名已存在' };
    throw err;
  }
  return { list: await listAdminDomains() };
}

async function removeTeamDomain(id) {
  const { rows } = await pool.query(`DELETE FROM team_domains WHERE id = $1 RETURNING id`, [id]);
  return rows[0] || null;
}

function publicAvatar(value) {
  return image.publicThumb(value);
}

function publicAvatarOriginal(value) {
  return image.publicOriginal(value);
}


const SERVICE_TIMEZONE = 'Asia/Shanghai';
const SERVICE_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function normalizeServiceTime(value) {
  if (value == null) return '';
  const raw = String(value).trim();
  const m = raw.match(/^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
  if (!m) return '';
  return `${String(m[1]).padStart(2, '0')}:${m[2]}`;
}

function timeToMinutes(value) {
  const normalized = normalizeServiceTime(value);
  if (!normalized) return null;
  const [hour, minute] = normalized.split(':').map(Number);
  return hour * 60 + minute;
}

function nowMinutesInShanghai(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: SERVICE_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const hour = Number(parts.find((part) => part.type === 'hour').value);
  const minute = Number(parts.find((part) => part.type === 'minute').value);
  return hour * 60 + minute;
}

function isOnlineNow(start, end, now = new Date()) {
  const serviceStart = normalizeServiceTime(start) || '09:00';
  const serviceEnd = normalizeServiceTime(end) || '21:00';
  if (serviceStart === serviceEnd) return true;
  const current = nowMinutesInShanghai(now);
  const from = timeToMinutes(serviceStart);
  const to = timeToMinutes(serviceEnd);
  if (from < to) return current >= from && current < to;
  return current >= from || current < to;
}

function publicServiceHours(row) {
  const serviceStart = normalizeServiceTime(row.service_start || row.serviceStart) || '09:00';
  const serviceEnd = normalizeServiceTime(row.service_end || row.serviceEnd) || '21:00';
  return {
    serviceStart,
    serviceEnd,
    serviceTimezone: SERVICE_TIMEZONE,
    online: isOnlineNow(serviceStart, serviceEnd),
  };
}

function collectServiceHoursUpdates(body, fields, params) {
  if (!body) return null;
  if (body.serviceStart !== undefined) {
    const start = normalizeServiceTime(body.serviceStart);
    if (!start || !SERVICE_TIME_RE.test(start)) return '服务开始时间格式不正确，请使用 HH:mm';
    params.push(start);
    fields.push(`service_start = $${params.length}`);
  }
  if (body.serviceEnd !== undefined) {
    const end = normalizeServiceTime(body.serviceEnd);
    if (!end || !SERVICE_TIME_RE.test(end)) return '服务结束时间格式不正确，请使用 HH:mm';
    params.push(end);
    fields.push(`service_end = $${params.length}`);
  }
  return null;
}

function publicSplash(row) {
  return {
    splashEnabled: row.splash_enabled !== false,
    splashAvatar: publicAvatar(row.splash_avatar),
    splashAvatarOriginal: publicAvatarOriginal(row.splash_avatar),
    splashWatermark: row.splash_watermark || '',
  };
}

function publicChannelView(profile) {
  return {
    nickname: profile.nickname,
    avatar: profile.avatar,
    avatarOriginal: profile.avatarOriginal || '',
    ownerType: profile.ownerType,
    chatSlug: profile.chatSlug || '',
    splashEnabled: profile.splashEnabled !== false,
    splashAvatar: profile.splashAvatar || '',
    splashAvatarOriginal: profile.splashAvatarOriginal || '',
    splashWatermark: profile.splashWatermark || '',
    welcomeAvatar: profile.welcomeAvatar || '',
    welcomeAvatarOriginal: profile.welcomeAvatarOriginal || '',
    ...publicServiceHours(profile),
  };
}

function collectSplashUpdates(body, fields, params) {
  if (!body) return null;
  if (body.splashEnabled !== undefined) {
    if (typeof body.splashEnabled !== 'boolean') return '参数不正确';
    params.push(body.splashEnabled);
    fields.push(`splash_enabled = $${params.length}`);
  }
  if (body.splashAvatar !== undefined) {
    if (typeof body.splashAvatar !== 'string' || body.splashAvatar.length > 500) return '开屏头像地址不正确';
    const splashStored = image.storedUploadPath(body.splashAvatar);
    if (splashStored == null) return '开屏头像地址不正确';
    params.push(splashStored);
    fields.push(`splash_avatar = $${params.length}`);
  }
  if (body.splashWatermark !== undefined) {
    if (typeof body.splashWatermark !== 'string' || body.splashWatermark.length > 32) return '水印文字需不超过 32 字';
    params.push(body.splashWatermark.trim());
    fields.push(`splash_watermark = $${params.length}`);
  }
  return null;
}

const WELCOME_TEXT_MAX = 200;

function normalizeWelcomeImage(value) {
  if (typeof value !== 'string') return null;
  const stored = image.storedUploadPath(value);
  if (stored == null) return null;
  if (stored.length > 500) return null;
  return stored;
}

function publicWelcome(row) {
  return {
    welcomeText: row.welcome_text || '',
    welcomeImage: row.welcome_image ? image.publicDisplay(row.welcome_image) : '',
    welcomeImageOriginal: row.welcome_image ? publicAvatarOriginal(row.welcome_image) : '',
    welcomeAvatar: publicAvatar(row.welcome_avatar),
    welcomeAvatarOriginal: publicAvatarOriginal(row.welcome_avatar),
  };
}

function collectWelcomeUpdates(body, fields, params) {
  if (!body) return null;
  if (body.welcomeText !== undefined) {
    if (typeof body.welcomeText !== 'string' || body.welcomeText.length > WELCOME_TEXT_MAX) {
      return `欢迎语文字需不超过 ${WELCOME_TEXT_MAX} 字`;
    }
    params.push(body.welcomeText.trim());
    fields.push(`welcome_text = $${params.length}`);
  }
  if (body.welcomeImage !== undefined) {
    const image = normalizeWelcomeImage(body.welcomeImage);
    if (image === null) return '欢迎语图片地址不正确';
    params.push(image);
    fields.push(`welcome_image = $${params.length}`);
  }
  if (body.welcomeAvatar !== undefined) {
    if (typeof body.welcomeAvatar !== 'string' || body.welcomeAvatar.length > 500) return '欢迎头像地址不正确';
    const stored = image.storedUploadPath(body.welcomeAvatar);
    if (stored == null) return '欢迎头像地址不正确';
    params.push(stored);
    fields.push(`welcome_avatar = $${params.length}`);
  }
  return null;
}

async function sendWelcomeMessages(conversation, owner) {
  const text = String((owner && (owner.welcome_text || owner.welcomeText)) || '').trim();
  const rawImage = (owner && (owner.welcome_image || owner.welcomeImage)) || '';
  const image = typeof rawImage === 'string' ? (normalizeWelcomeImage(rawImage) || '') : '';
  if (!text && !image) return [];
  const senderType = conversation.owner_type;
  const senderId = conversation.owner_id;
  const sent = [];
  if (text && image) {
    sent.push(await insertMessage({
      conversationId: conversation.id,
      senderType,
      senderId,
      msgType: 'image_text',
      content: JSON.stringify({ path: image, text }),
    }));
    return sent;
  }
  if (text) {
    sent.push(await insertMessage({
      conversationId: conversation.id,
      senderType,
      senderId,
      msgType: 'text',
      content: text,
    }));
  }
  if (image) {
    sent.push(await insertMessage({
      conversationId: conversation.id,
      senderType,
      senderId,
      msgType: 'image',
      content: image,
    }));
  }
  return sent;
}

function teamPublicProfile(user) {
  return {
    ownerType: 'team',
    ownerId: user.id,
    name: user.cs_nickname || user.username,
    nickname: user.cs_nickname || user.username,
    avatar: publicAvatar(user.cs_avatar),
    avatarOriginal: publicAvatarOriginal(user.cs_avatar),
    chatSlug: user.chat_slug,
    chatUrl: chatUrl(user.chat_slug),
    embedCode: embedCode(user.chat_slug),
    ...publicSplash(user),
    ...publicWelcome(user),
    ...publicServiceHours(user),
  };
}

async function teamPublicProfileResolved(user) {
  const profile = teamPublicProfile(user);
  if (!user || !user.id) return profile;
  try {
    const host = await domainPool.hostForTeam(user.id);
    if (!host) return profile;
    return {
      ...profile,
      chatDomain: host,
      chatUrl: chatUrl(user.chat_slug, host),
      embedCode: embedCode(user.chat_slug, host),
    };
  } catch (err) {
    console.error('[domain-pool] team link', err && err.message);
    return profile;
  }
}

function agentPublicProfile(agent) {
  const name = agent.cs_nickname || agent.name;
  return {
    ownerType: 'agent',
    ownerId: agent.id,
    teamId: agent.team_id,
    name,
    nickname: name,
    avatar: publicAvatar(agent.cs_avatar),
    avatarOriginal: publicAvatarOriginal(agent.cs_avatar),
    chatSlug: agent.chat_slug,
    chatDomain: assignedDomainOf(agent) || '',
    chatUrl: chatUrl(agent.chat_slug, assignedDomainOf(agent)),
    embedCode: embedCode(agent.chat_slug, assignedDomainOf(agent)),
    ...publicSplash(agent),
    ...publicWelcome(agent),
    ...publicServiceHours(agent),
  };
}

function publicAgent(agent) {
  return {
    id: agent.id,
    teamId: agent.team_id,
    username: agent.username,
    name: agent.name,
    csNickname: agent.cs_nickname,
    csAvatar: publicAvatar(agent.cs_avatar),
    csAvatarOriginal: publicAvatarOriginal(agent.cs_avatar),
    status: agent.status,
    chatSlug: agent.chat_slug,
    chatDomain: assignedDomainOf(agent) || '',
    chatUrl: chatUrl(agent.chat_slug, assignedDomainOf(agent)),
    operatorCode: agent.operator_code || '',
    operatorUrl: operatorUrl(agent.operator_code),
    embedCode: embedCode(agent.chat_slug, assignedDomainOf(agent)),
    lastLoginAt: agent.last_login_at || null,
    lastLoginIp: agent.last_login_ip || '',
    lastLoginProvince: agent.last_login_province || '',
    lastLoginCity: agent.last_login_city || '',
    ...publicSplash(agent),
    ...publicWelcome(agent),
    ...publicServiceHours(agent),
    createdAt: agent.created_at,
    updatedAt: agent.updated_at,
  };
}

function serializeMessage(row, { hideRecalled = false, forVisitor = false } = {}) {
  if (hideRecalled && row.recalled) return null;
  const item = {
    id: row.id,
    conversationId: row.conversation_id,
    senderType: row.sender_type,
    senderId: row.sender_id,
    type: row.msg_type,
    content: row.recalled && forVisitor ? '' : mediaUrl(row.msg_type, row.content),
    createdAt: row.created_at,
  };
  if (!forVisitor) {
    item.recalled = row.recalled;
    item.recalledAt = row.recalled_at;
    item.visitorReadAt = row.visitor_read_at;
  }
  if (row.recalled && forVisitor) return null;
  if (row.recalled && !forVisitor) {
    item.content = row.msg_type === 'text' || row.msg_type === 'emoji' ? row.content : mediaUrl(row.msg_type, row.content);
  }
  if (row.msg_type === 'file') decorateFileMessage(item, row.content);
  if (row.msg_type === 'image_text') decorateImageTextMessage(item, row.content);
  if (row.msg_type === 'image' && item.content) {
    item.original = publicAvatarOriginal(row.content);
  }
  return item;
}


function parseFilePayload(content) {
  if (content && typeof content === 'object') return content;
  if (typeof content !== 'string') return { path: '' };
  const trimmed = content.trim();
  if (trimmed.startsWith('{')) {
    try {
      const data = JSON.parse(trimmed);
      if (data && (data.path || data.url)) return data;
    } catch {
      // keep as path
    }
  }
  return { path: content };
}

function filePublicUrl(data, variant) {
  const value = (data && (data.path || data.url)) || '';
  if (variant === 'display') return image.publicDisplay(value);
  return image.publicOriginal(value);
}

function decorateFileMessage(item, rawContent) {
  const data = parseFilePayload(rawContent);
  const publicUrl = filePublicUrl(data);
  item.content = publicUrl;
  item.fileName = data.name || path.basename(data.path || data.url || '');
  item.fileSize = Number(data.size) || 0;
  return item;
}

function isAllowedFileUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function fileNameFromLocation(value) {
  try {
    const u = new URL(value);
    return path.basename(decodeURIComponent(u.pathname || '')) || '';
  } catch {
    return path.basename(String(value).split('?')[0] || '');
  }
}

function cleanFileName(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\r\n]/g, '').trim();
}

function prepareMessageContent(type, body) {
  if (!MSG_TYPES.includes(type)) return { error: '消息内容不正确' };
  if (type === 'file') {
    body = body || {};
    let raw = body.content;
    let name = cleanFileName(body.name || body.fileName);
    let size = Number(body.fileSize || body.size) || 0;
    if (raw && typeof raw === 'object') {
      name = name || cleanFileName(raw.name);
      size = size || Number(raw.size) || 0;
      raw = raw.path || raw.url || '';
    }
    if (raw == null || raw === '') raw = body.path || body.url || '';
    if (typeof raw !== 'string') return { error: '消息内容不正确' };
    const parsed = parseFilePayload(raw.trim());
    let location = String(parsed.path || parsed.url || '').trim();
    name = name || cleanFileName(parsed.name);
    size = size || Number(parsed.size) || 0;
    if (!location) return { error: '请填写文件链接' };
    if (location.length > 2000) return { error: '文件链接过长' };
    const origin = String(PUBLIC_ORIGIN || '').replace(/\/$/, '');
    if (origin && (location === origin || location.startsWith(origin + '/'))) {
      location = location.slice(origin.length) || '/';
    }
    name = name.slice(0, 255);
    if (location.startsWith('http://') || location.startsWith('https://')) {
      if (!isAllowedFileUrl(location)) return { error: '文件链接不正确' };
    } else if (!location.startsWith('/uploads/')) {
      return { error: '文件链接不正确，需为 http 或 https 地址' };
    }
    const stored = { path: location, name: name || fileNameFromLocation(location) || 'file' };
    if (size > 0) stored.size = size;
    return { content: JSON.stringify(stored) };
  }
  const content = body && body.content;
  if (typeof content !== 'string' || !content.trim()) return { error: '消息内容不正确' };
  if ((type === 'text' || type === 'emoji') && content.length > 2000) return { error: '消息过长' };
  return { content: content.trim() };
}

function parseImageTextPayload(content) {
  if (content && typeof content === 'object') return content;
  if (typeof content !== 'string') return { path: '', text: '' };
  const trimmed = content.trim();
  if (trimmed.startsWith('{')) {
    try {
      const data = JSON.parse(trimmed);
      if (data && (data.path || data.url || data.text)) {
        return { path: data.path || data.url || '', text: data.text || '' };
      }
    } catch {
      // keep as path
    }
  }
  return { path: content, text: '' };
}

function decorateImageTextMessage(item, rawContent) {
  const data = parseImageTextPayload(rawContent);
  item.content = filePublicUrl(data, 'display');
  item.original = filePublicUrl(data);
  item.text = String(data.text || '');
  item.caption = item.text;
  return item;
}

function mediaUrl(type, content) {
  if (type === 'file') {
    const decorated = decorateFileMessage({ type }, content);
    return decorated.content;
  }
  if (type === 'image_text') {
    const decorated = decorateImageTextMessage({ type }, content);
    return decorated.content;
  }
  if (type === 'image') return image.publicDisplay(content);
  if (type === 'video') return image.publicOriginal(content);
  return content;
}


async function uniqueSlug(client = pool) {
  for (let i = 0; i < 8; i += 1) {
    const value = slug();
    const users = await client.query('SELECT 1 FROM users WHERE chat_slug = $1', [value]);
    const agents = await client.query('SELECT 1 FROM agents WHERE chat_slug = $1', [value]);
    if (users.rowCount === 0 && agents.rowCount === 0) return value;
  }
  throw new Error('failed to generate chat slug');
}

async function countEnabledAgents(teamId, client = pool) {
  const { rows } = await client.query(
    `SELECT COUNT(*)::int AS total FROM agents WHERE team_id = $1 AND status = 'enabled'`,
    [teamId]
  );
  return rows[0].total;
}

function canCreateSeat(seatQuota, enabledCount) {
  if (seatQuota === -1) return false;
  if (seatQuota === 0) return true;
  return enabledCount < seatQuota;
}

async function getChannelBySlug(chatSlug, req) {
  const host = requestHost(req);
  const userRes = await pool.query(
    `SELECT * FROM users WHERE chat_slug = $1 AND role = 'user' AND status = 'enabled'`,
    [chatSlug]
  );
  if (userRes.rows[0]) {
    if (!isTeamPlanActive(userRes.rows[0])) return null;
    if (host && !isMainHost(host)) return null;
    return { ownerType: 'team', owner: userRes.rows[0], teamId: userRes.rows[0].id, profile: teamPublicProfile(userRes.rows[0]) };
  }
  const agentRes = await pool.query(
    `SELECT a.*, u.status AS team_status, u.plan_code AS team_plan_code, u.plan_expires_at AS team_plan_expires_at
       FROM agents a
       JOIN users u ON u.id = a.team_id
      WHERE a.chat_slug = $1`,
    [chatSlug]
  );
  const agent = agentRes.rows[0];
  if (!agent || agent.status !== 'enabled' || agent.team_status !== 'enabled') return null;
  if (!isTeamPlanActive({ role: 'user', plan_code: agent.team_plan_code, plan_expires_at: agent.team_plan_expires_at })) return null;
  const domain = await getDomainByAgentId(agent.id);
  agent.chat_domain = domain;

  // 该客服可用的域名 = team_domains 手绑的 + user_sites 商城买的
  const siteRes = await pool.query(
    "SELECT domain FROM user_sites WHERE chat_slug = $1 AND status <> 'deleted'",
    [chatSlug]
  );
  let poolHosts = [];
  try {
    const pooled = await pool.query(
      `SELECT s.host
         FROM domain_pool_sites s
         JOIN domain_pool p ON p.id = s.pool_id
        WHERE s.agent_id = $1
          AND s.status = 'active'
          AND s.wechat_state = 'safe'
          AND p.usable = TRUE
          AND p.status = 'active'`,
      [agent.id]
    );
    poolHosts = pooled.rows.map((row) => row.host);
  } catch (err) {
    if (!err || err.code !== '42P01') console.error('[domain-pool] agent sites', err && err.message);
  }
  const allowed = new Set([domain, ...siteRes.rows.map((r) => r.domain), ...poolHosts].filter(Boolean));
  agent.chat_domain = domain || (siteRes.rows[0] && siteRes.rows[0].domain) || poolHosts[0] || '';

  // 主站（hzx188.cc）永远放行；自定义域名才需要匹配绑定关系
  if (host && !isMainHost(host)) {
    if (allowed.size && !allowed.has(host)) return null;
    if (!allowed.size) return null;
  }
  return { ownerType: 'agent', owner: agent, teamId: agent.team_id, profile: agentPublicProfile(agent) };
}

async function getChannelByHost(req) {
  const host = requestHost(req);
  if (!host || isMainHost(host)) return null;

  // 1) 手绑域名（team_domains）
  let { rows } = await pool.query(
    `SELECT a.*, u.status AS team_status, d.domain AS chat_domain
       FROM team_domains d
       JOIN agents a ON a.id = d.agent_id
       JOIN users u ON u.id = a.team_id
      WHERE d.domain = $1`,
    [host]
  );

  // 2) 商城买的域名（user_sites），通过 chat_slug 关联客服
  if (!rows[0]) {
    ({ rows } = await pool.query(
      `SELECT a.*, u.status AS team_status, s.domain AS chat_domain
         FROM user_sites s
         JOIN agents a ON a.chat_slug = s.chat_slug AND a.team_id = s.user_id
         JOIN users u ON u.id = a.team_id
        WHERE s.domain = $1 AND s.status <> 'deleted'`,
      [host]
    ));
  }

  const agent = rows[0];
  if (!agent) return channelFromPoolHost(host);
  if (agent.status !== 'enabled' || agent.team_status !== 'enabled') return null;
  return { ownerType: 'agent', owner: agent, teamId: agent.team_id, profile: agentPublicProfile(agent) };
}

async function getOrCreateConversation({ ownerType, ownerId, teamId, visitorId }) {
  const existing = await pool.query(
    `SELECT * FROM conversations WHERE owner_type = $1 AND owner_id = $2 AND visitor_id = $3`,
    [ownerType, ownerId, visitorId]
  );
  if (existing.rows[0]) return { conversation: existing.rows[0], created: false };
  const inserted = await pool.query(
    `INSERT INTO conversations (owner_type, owner_id, team_id, visitor_id)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (owner_type, owner_id, visitor_id) DO NOTHING
     RETURNING *`,
    [ownerType, ownerId, teamId, visitorId]
  );
  if (inserted.rows[0]) return { conversation: inserted.rows[0], created: true };
  const again = await pool.query(
    `SELECT * FROM conversations WHERE owner_type = $1 AND owner_id = $2 AND visitor_id = $3`,
    [ownerType, ownerId, visitorId]
  );
  return { conversation: again.rows[0], created: false };
}

const ENTRY_URL_MAX = 2048;
const OWN_ENTRY_DOMAIN_TTL_MS = 60 * 1000;
let ownEntryDomainCache = { at: 0, set: null };

function normalizeEntryUrl(raw) {
  if (raw == null) return '';
  const s = String(raw).trim();
  if (!s || s.length > ENTRY_URL_MAX) return '';
  let u;
  try {
    u = new URL(s);
  } catch {
    return '';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  if (!u.hostname) return '';
  if (u.pathname.startsWith('/api/')) return '';
  u.username = '';
  u.password = '';
  u.hash = '';
  return u.toString().slice(0, ENTRY_URL_MAX);
}

function entryUrlHost(url) {
  try {
    return normalizeDomain(new URL(url).hostname);
  } catch {
    return '';
  }
}

async function loadOwnEntryDomains() {
  const set = new Set();
  const originHost = normalizeDomain(PUBLIC_ORIGIN);
  if (originHost) set.add(originHost);
  set.add('hzx188.cc');
  const { rows } = await pool.query(
    `SELECT domain FROM team_domains
     UNION
     SELECT domain FROM user_sites WHERE status <> 'deleted'`
  );
  for (const row of rows) {
    const domain = normalizeDomain(row.domain);
    if (domain) set.add(domain);
  }
  try {
    const hosts = await domainPool.listUsableHosts();
    for (const host of hosts) {
      const domain = normalizeDomain(host);
      if (domain) set.add(domain);
    }
  } catch (err) {
    if (!err || err.code !== '42P01') console.error('[domain-pool] entry hosts', err && err.message);
  }
  return set;
}

function invalidateOwnEntryCache() {
  ownEntryDomainCache = { at: 0, set: null };
}

async function channelFromPoolHost(host) {
  let binding = null;
  try {
    binding = await domainPool.lookupBinding(host);
  } catch (err) {
    if (!err || err.code !== '42P01') console.error('[domain-pool] host', err && err.message);
    return null;
  }
  if (!binding) return null;
  if (binding.agent_id) {
    const agentRes = await pool.query(
      `SELECT a.*, u.status AS team_status
         FROM agents a
         JOIN users u ON u.id = a.team_id
        WHERE a.id = $1`,
      [binding.agent_id]
    );
    const agent = agentRes.rows[0];
    if (!agent || agent.status !== 'enabled' || agent.team_status !== 'enabled') return null;
    agent.chat_domain = binding.host;
    return { ownerType: 'agent', owner: agent, teamId: agent.team_id, profile: agentPublicProfile(agent) };
  }
  const userRes = await pool.query(
    `SELECT * FROM users WHERE id = $1 AND role = 'user' AND status = 'enabled'`,
    [binding.team_id]
  );
  const user = userRes.rows[0];
  if (!user) return null;
  const profile = teamPublicProfile(user);
  profile.chatDomain = binding.host;
  profile.chatUrl = chatUrl(user.chat_slug, binding.host);
  profile.embedCode = embedCode(user.chat_slug, binding.host);
  return { ownerType: 'team', owner: user, teamId: user.id, profile };
}

async function getOwnEntryDomains() {
  if (ownEntryDomainCache.set && Date.now() - ownEntryDomainCache.at < OWN_ENTRY_DOMAIN_TTL_MS) {
    return ownEntryDomainCache.set;
  }
  const set = await loadOwnEntryDomains();
  ownEntryDomainCache = { at: Date.now(), set };
  return set;
}

function isOwnEntryUrl(url, ownDomains) {
  const host = entryUrlHost(url);
  return !!(host && ownDomains && ownDomains.has(host));
}

/** 工作台展示：只返回我们自己站点的链接，外站来源一律视为没有。 */
function visibleEntryUrl(raw, ownDomains) {
  const n = normalizeEntryUrl(raw);
  if (!n) return '';
  const domains = ownDomains || (ownEntryDomainCache && ownEntryDomainCache.set);
  if (!domains) return '';
  return isOwnEntryUrl(n, domains) ? n : '';
}

/** 只收集我们自己的域名。短链/iframe 外层若也是我们的站点则优先，外站跳转一律忽略。 */
function collectEntryUrl(req, ownDomains) {
  const b = (req && req.body) || {};
  const headerReferer = req && typeof req.get === 'function' ? (req.get('referer') || req.get('referrer') || '') : '';
  const ordered = [
    b.outerUrl,
    b.outer,
    b.parentUrl,
    b.parent,
    b.entryUrl,
    b.entry_url,
    b.sourceUrl,
    b.source,
    b.referrer,
    b.referer,
    headerReferer,
  ];
  for (const c of ordered) {
    const n = normalizeEntryUrl(c);
    if (n && isOwnEntryUrl(n, ownDomains)) return n;
  }
  return '';
}

/**
 * 只在首次写入我们自己的链接。
 * 已写入外站链接时，若这次拿到了自己的链接则改过来，否则清空，避免工作台露出外站。
 */
async function rememberEntryUrl(conversation, req) {
  if (!conversation || !conversation.id) return conversation;
  const own = await getOwnEntryDomains();
  const stored = visibleEntryUrl(conversation.entry_url, own);
  if (stored) return { ...conversation, entry_url: stored };
  const url = collectEntryUrl(req, own);
  const { rows } = await pool.query(
    `UPDATE conversations
        SET entry_url = $1
      WHERE id = $2
      RETURNING *`,
    [url, conversation.id]
  );
  return rows[0] ? { ...conversation, ...rows[0] } : { ...conversation, entry_url: url };
}


async function touchVisitorDevice(visitor, req) {
  if (!visitor || !visitor.id) return visitor;
  const info = collectDeviceInput(req);
  if (!info.userAgent && !info.deviceModel) return visitor;
  const { rows } = await pool.query(
    `UPDATE visitors
        SET user_agent = CASE WHEN $1 = '' THEN user_agent ELSE $1 END,
            device_model = CASE WHEN $2 = '' THEN device_model ELSE $2 END,
            device_type = CASE WHEN $3 = '' THEN device_type ELSE $3 END,
            device_os = CASE WHEN $4 = '' THEN device_os ELSE $4 END,
            device_browser = CASE WHEN $5 = '' THEN device_browser ELSE $5 END
      WHERE id = $6
      RETURNING *`,
    [info.userAgent, info.deviceModel, info.deviceType, info.deviceOs, info.deviceBrowser, visitor.id]
  );
  return rows[0] || visitor;
}

async function conversationForStaff(id, staff) {
  await getOwnEntryDomains();
  const { rows } = await pool.query(
    `SELECT c.*,
            v.public_id AS visitor_public_id,
            v.ip,
            v.province,
            v.city,
            v.device_model,
            v.device_type,
            v.device_os,
            v.device_browser,
            r.remark,
            r.updated_at AS remark_updated_at,
            r.reserved_name,
            r.reserved_phone,
            r.reserved_at,
            a.name AS agent_name,
            a.username AS agent_username
       FROM conversations c
       JOIN visitors v ON v.id = c.visitor_id
       LEFT JOIN visitor_remarks r ON r.visitor_id = c.visitor_id AND r.team_id = c.team_id
       LEFT JOIN agents a ON c.owner_type = 'agent' AND a.id = c.owner_id
      WHERE c.id = $1`,
    [id]
  );
  const conv = rows[0];
  if (!conv) return null;
  if (staff.actorType === 'team' && conv.team_id !== staff.teamId) return null;
  if (staff.actorType === 'agent' && !(conv.owner_type === 'agent' && conv.owner_id === staff.agentId)) return null;
  return conv;
}

function publicConversation(row) {
  return {
    id: row.id,
    ownerType: row.owner_type,
    ownerId: row.owner_id,
    teamId: row.team_id,
    visitorId: row.visitor_id,
    visitorPublicId: row.visitor_public_id,
    ip: row.ip || '',
    province: row.province || '',
    city: row.city || '',
    deviceModel: row.device_model || '',
    deviceType: row.device_type || '',
    deviceOs: row.device_os || '',
    deviceBrowser: row.device_browser || '',
    entryUrl: visibleEntryUrl(row.entry_url),
    remark: row.remark || '',
    remarkUpdatedAt: row.remark_updated_at || null,
    reservedName: row.reserved_name || '',
    reservedPhone: row.reserved_phone || '',
    reservedAt: row.reserved_at || null,
    agentName: row.agent_name || '',
    agentUsername: row.agent_username || '',
    lastMessage: row.last_message || null,
    lastMessageAt: row.last_message_at,
    unreadCount: row.unread_count || 0,
    closedAt: row.closed_at || null,
    createdAt: row.created_at,
  };
}

async function listConversations({ teamId, agentId, actorType, actorId, keyword, page, pageSize, status }) {
  await getOwnEntryDomains();
  const params = [];
  let where = 'WHERE c.team_id = $1';
  params.push(teamId);
  if (agentId) {
    params.push(agentId);
    where += ` AND c.owner_type = 'agent' AND c.owner_id = $${params.length}`;
  }
  if (actorType && actorId) {
    params.push(actorType, actorId);
    where += ` AND NOT EXISTS (
      SELECT 1 FROM conversation_hides h
       WHERE h.conversation_id = c.id
         AND h.actor_type = $${params.length - 1}
         AND h.actor_id = $${params.length}
    )`;
  }
  if (status === 'open') {
    where += ' AND c.closed_at IS NULL';
  } else if (status === 'closed') {
    where += ' AND c.closed_at IS NOT NULL';
  }
  if (keyword) {
    params.push(`%${keyword}%`);
    where += ` AND (v.public_id ILIKE $${params.length} OR COALESCE(r.remark, '') ILIKE $${params.length} OR COALESCE(v.ip, '') ILIKE $${params.length} OR COALESCE(v.province, '') ILIKE $${params.length} OR COALESCE(v.city, '') ILIKE $${params.length} OR COALESCE(v.device_model, '') ILIKE $${params.length} OR COALESCE(v.device_os, '') ILIKE $${params.length} OR COALESCE(v.device_browser, '') ILIKE $${params.length})`;
  }
  const totalRes = await pool.query(
    `SELECT COUNT(*)::int AS total
       FROM conversations c
       JOIN visitors v ON v.id = c.visitor_id
       LEFT JOIN visitor_remarks r ON r.visitor_id = c.visitor_id AND r.team_id = c.team_id
     ${where}`,
    params
  );
  params.push(pageSize, (page - 1) * pageSize);
  const listRes = await pool.query(
    `SELECT c.*,
            v.public_id AS visitor_public_id,
            v.ip,
            v.province,
            v.city,
            v.device_model,
            v.device_type,
            v.device_os,
            v.device_browser,
            r.remark,
            r.updated_at AS remark_updated_at,
            r.reserved_name,
            r.reserved_phone,
            r.reserved_at,
            a.name AS agent_name,
            a.username AS agent_username,
            (
              SELECT json_build_object(
                'id', m.id,
                'type', m.msg_type,
                'content', m.content,
                'recalled', m.recalled,
                'createdAt', m.created_at
              )
              FROM messages m
              WHERE m.conversation_id = c.id
              ORDER BY m.id DESC
              LIMIT 1
            ) AS last_message,
            (
              SELECT COUNT(*)::int
              FROM messages m
              WHERE m.conversation_id = c.id
                AND m.sender_type = 'visitor'
                AND m.recalled = FALSE
                AND (c.staff_read_at IS NULL OR m.created_at > c.staff_read_at)
            ) AS unread_count
       FROM conversations c
       JOIN visitors v ON v.id = c.visitor_id
       LEFT JOIN visitor_remarks r ON r.visitor_id = c.visitor_id AND r.team_id = c.team_id
       LEFT JOIN agents a ON c.owner_type = 'agent' AND a.id = c.owner_id
     ${where}
     ORDER BY c.last_message_at DESC NULLS LAST, c.id DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return {
    list: listRes.rows.map((row) => {
      const item = publicConversation(row);
      if (item.lastMessage && item.lastMessage.recalled) {
        item.lastMessage = { ...item.lastMessage, content: '', type: item.lastMessage.type };
      } else if (item.lastMessage) {
        if (item.lastMessage.type === 'file') decorateFileMessage(item.lastMessage, item.lastMessage.content);
        else if (item.lastMessage.type === 'image_text') decorateImageTextMessage(item.lastMessage, item.lastMessage.content);
        else {
          const raw = item.lastMessage.content;
          item.lastMessage.content = mediaUrl(item.lastMessage.type, raw);
          if (item.lastMessage.type === 'image') item.lastMessage.original = publicAvatarOriginal(raw);
        }
      }
      return item;
    }),
    total: totalRes.rows[0].total,
    page,
    pageSize,
  };
}

async function listMessages(conversationId, { beforeId, limit, forVisitor }) {
  const params = [conversationId];
  let where = 'WHERE conversation_id = $1';
  if (forVisitor) where += ' AND recalled = FALSE';
  if (beforeId) {
    params.push(beforeId);
    where += ` AND id < $${params.length}`;
  }
  params.push(limit);
  const { rows } = await pool.query(
    `SELECT * FROM messages ${where} ORDER BY id DESC LIMIT $${params.length}`,
    params
  );
  return rows
    .reverse()
    .map((row) => serializeMessage(row, { hideRecalled: forVisitor, forVisitor }))
    .filter(Boolean);
}

async function insertMessage({ conversationId, senderType, senderId, msgType, content }) {
  const { rows } = await pool.query(
    `INSERT INTO messages (conversation_id, sender_type, sender_id, msg_type, content)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [conversationId, senderType, senderId, msgType, content]
  );
  await pool.query(
    `UPDATE conversations SET last_message_at = NOW() WHERE id = $1`,
    [conversationId]
  );
  await pool.query(`DELETE FROM conversation_hides WHERE conversation_id = $1`, [conversationId]);
  return rows[0];
}

async function setConversationClosed(conversationId, closed) {
  const { rows } = await pool.query(
    closed
      ? `UPDATE conversations SET closed_at = COALESCE(closed_at, NOW()) WHERE id = $1 RETURNING *`
      : `UPDATE conversations SET closed_at = NULL WHERE id = $1 RETURNING *`,
    [conversationId]
  );
  return rows[0] || null;
}

/**
 * 全部结束 = 清空操作账号自己的会话列表：
 * 把该账号列表里能看到的全部会话按「单条删除」(conversation_hides) 的同一方式隐藏，
 * 只影响这个操作账号自己，不删除会话/消息，不影响对方、其他账号和访客；
 * 之后会话再有新消息时会和单条删除一样重新出现。
 */
async function hideAllConversationsForStaff({ teamId, agentId, actorType, actorId }) {
  const params = [actorType, actorId, teamId];
  let scope = 'c.team_id = $3';
  if (actorType === 'agent') {
    params.push(agentId);
    scope += ` AND c.owner_type = 'agent' AND c.owner_id = $${params.length}`;
  } else if (actorType !== 'team') {
    throw new Error('unsupported actor');
  }
  const { rows } = await pool.query(
    `INSERT INTO conversation_hides (conversation_id, actor_type, actor_id)
     SELECT c.id, $1::varchar, $2::int
       FROM conversations c
      WHERE ${scope}
        AND NOT EXISTS (
          SELECT 1 FROM conversation_hides h
           WHERE h.conversation_id = c.id AND h.actor_type = $1::varchar AND h.actor_id = $2::int
        )
     ON CONFLICT (conversation_id, actor_type, actor_id) DO NOTHING
     RETURNING conversation_id`,
    params
  );
  return rows.length;
}

async function hideConversationForStaff(conversationId, actorType, actorId) {
  await pool.query(
    `INSERT INTO conversation_hides (conversation_id, actor_type, actor_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (conversation_id, actor_type, actor_id)
     DO UPDATE SET hidden_at = NOW()`,
    [conversationId, actorType, actorId]
  );
}

async function recallMessage(messageId, staff) {
  const { rows } = await pool.query(
    `SELECT m.*, c.team_id, c.owner_type, c.owner_id
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
      WHERE m.id = $1`,
    [messageId]
  );
  const row = rows[0];
  if (!row) return { error: 404, message: '消息不存在' };
  if (staff.actorType === 'team' && row.team_id !== staff.teamId) {
    return { error: 403, message: '没有权限' };
  }
  if (staff.actorType === 'agent' && !(row.owner_type === 'agent' && row.owner_id === staff.agentId)) {
    return { error: 403, message: '没有权限' };
  }
  if (row.recalled) return { error: 400, message: '消息已撤回' };
  const updated = await pool.query(
    `UPDATE messages SET recalled = TRUE, recalled_at = NOW() WHERE id = $1 RETURNING *`,
    [messageId]
  );
  return { message: updated.rows[0], conversation: row };
}

async function markVisitorRead(conversationId, upToId) {
  const { rows } = await pool.query(
    `UPDATE messages
        SET visitor_read_at = COALESCE(visitor_read_at, NOW())
      WHERE conversation_id = $1
        AND id <= $2
        AND sender_type <> 'visitor'
        AND recalled = FALSE
        AND visitor_read_at IS NULL
      RETURNING id, visitor_read_at`,
    [conversationId, upToId]
  );
  return rows;
}

async function markStaffRead(conversationId) {
  await pool.query(`UPDATE conversations SET staff_read_at = NOW() WHERE id = $1`, [conversationId]);
}

async function upsertRemark({ visitorId, teamId, remark, actorType, actorId }) {
  const { rows } = await pool.query(
    `INSERT INTO visitor_remarks (visitor_id, team_id, remark, updated_by_type, updated_by_id, updated_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (visitor_id, team_id)
     DO UPDATE SET remark = EXCLUDED.remark, updated_by_type = EXCLUDED.updated_by_type,
                   updated_by_id = EXCLUDED.updated_by_id, updated_at = NOW()
     RETURNING *`,
    [visitorId, teamId, remark, actorType, actorId]
  );
  return rows[0];
}

function normalizeReservedName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/\s+/g, ' ');
  const len = [...name].length;
  if (len < 2 || len > 20) return null;
  if (/[<>]/.test(name)) return null;
  return name;
}

function normalizeReservedPhone(value) {
  if (typeof value !== 'string') return null;
  const phone = value.trim().replace(/[\s-]/g, '');
  if (!/^1[3-9]\d{9}$/.test(phone)) return null;
  return phone;
}

function formatReservedRemark(phone, name) {
  return `${phone} ${name}`;
}

function publicReserve(row) {
  if (!row || !row.reserved_at) {
    return {
      reserved: false,
      reservedName: '',
      reservedPhone: '',
      reservedAt: null,
      remark: (row && row.remark) || '',
    };
  }
  return {
    reserved: true,
    reservedName: row.reserved_name || '',
    reservedPhone: row.reserved_phone || '',
    reservedAt: row.reserved_at,
    remark: row.remark || '',
  };
}

async function getVisitorReserve(visitorId, teamId) {
  const { rows } = await pool.query(
    `SELECT * FROM visitor_remarks WHERE visitor_id = $1 AND team_id = $2`,
    [visitorId, teamId]
  );
  return rows[0] || null;
}

async function saveVisitorReserve({ visitorId, teamId, name, phone, conversationId }) {
  const remark = formatReservedRemark(phone, name);
  const { rows } = await pool.query(
    `INSERT INTO visitor_remarks (
        visitor_id, team_id, remark, updated_by_type, updated_by_id, updated_at,
        reserved_name, reserved_phone, reserved_at
      )
     VALUES ($1, $2, $3, 'visitor', $4, NOW(), $5, $6, NOW())
     ON CONFLICT (visitor_id, team_id)
     DO UPDATE SET
       remark = EXCLUDED.remark,
       updated_by_type = EXCLUDED.updated_by_type,
       updated_by_id = EXCLUDED.updated_by_id,
       updated_at = NOW(),
       reserved_name = EXCLUDED.reserved_name,
       reserved_phone = EXCLUDED.reserved_phone,
       reserved_at = EXCLUDED.reserved_at
     RETURNING *`,
    [visitorId, teamId, remark, visitorId, name, phone]
  );
  if (conversationId) {
    await pool.query(`UPDATE conversations SET last_message_at = NOW() WHERE id = $1`, [conversationId]);
    await pool.query(`DELETE FROM conversation_hides WHERE conversation_id = $1`, [conversationId]);
  }
  return rows[0];
}

async function sendWelcomeIfNeeded(conversation, owner) {
  const { rows } = await pool.query(
    `SELECT id FROM messages WHERE conversation_id = $1 LIMIT 1`,
    [conversation.id]
  );
  if (rows[0]) return [];
  return sendWelcomeMessages(conversation, owner);
}

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp']);
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.m4v']);
const FILE_EXTS = new Set([
  '.apk', '.xapk', '.apks', '.aab', '.ipa',
  '.zip', '.rar', '.7z', '.exe', '.msi', '.dmg', '.pkg',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.txt', '.csv',
]);
const MSG_TYPES = ['text', 'image', 'video', 'emoji', 'file'];

function safeOriginalName(filename) {
  const base = path.basename(String(filename || 'file')).replace(/[\r\n]/g, '').slice(0, 120);
  return base || 'file';
}

function fileKind(filename, mime) {
  const ext = path.extname(filename || '').toLowerCase();
  if (IMAGE_EXTS.has(ext) || (mime && mime.startsWith('image/') && ext !== '.svg')) return { kind: 'image', ext: ext || '.jpg' };
  if (VIDEO_EXTS.has(ext) || (mime && mime.startsWith('video/'))) return { kind: 'video', ext: ext || '.mp4' };
  if (FILE_EXTS.has(ext)) return { kind: 'file', ext };
  return null;
}

function ensureUploadDir() {
  const dir = path.join(UPLOAD_DIR, 'cs');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function saveUploadFile(file) {
  const info = fileKind(file.originalname, file.mimetype);
  if (!info) return { error: '仅支持图片、视频或附件（如 apk）' };
  const max = info.kind === 'image' ? 10 * 1024 * 1024 : 200 * 1024 * 1024;
  if (file.size > max) {
    if (info.kind === 'image') return { error: '图片不能超过 10MB' };
    if (info.kind === 'video') return { error: '视频不能超过 200MB' };
    return { error: '附件不能超过 200MB' };
  }
  const dir = ensureUploadDir();
  const name = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${info.ext}`;
  const abs = path.join(dir, name);
  fs.writeFileSync(abs, file.buffer);
  const rel = `/uploads/cs/${name}`;
  if (info.kind === 'image') {
    try {
      await image.writeVariants(abs);
    } catch (err) {
      console.error('image variants failed', name, err.message);
    }
  }
  return {
    kind: info.kind,
    url: rel,
    publicUrl: rel,
    thumbUrl: info.kind === 'image' ? image.publicThumb(rel) : rel,
    displayUrl: info.kind === 'image' ? image.publicDisplay(rel) : rel,
    originalUrl: rel,
    name: safeOriginalName(file.originalname),
    size: file.size,
    ext: info.ext,
  };
}

const visitors = new Set();


async function uniqueVisitorPublicId(client = pool) {
  for (let i = 0; i < 10; i += 1) {
    const value = genVisitorPublicId();
    const found = await client.query('SELECT 1 FROM visitors WHERE public_id = $1', [value]);
    if (found.rowCount === 0) return value;
  }
  throw new Error('failed to generate visitor id');
}

async function isIpBlocked(teamId, ip) {
  const value = (ip || '').trim();
  if (!value) return false;
  const { rows } = await pool.query(
    'SELECT 1 FROM ip_blacklist WHERE team_id = $1 AND ip = $2 LIMIT 1',
    [teamId, value]
  );
  return rows.length > 0;
}

function publicBlacklistItem(row) {
  return {
    id: row.id,
    ip: row.ip,
    reason: row.reason || '',
    createdByType: row.created_by_type,
    createdById: row.created_by_id,
    createdAt: row.created_at,
  };
}

async function listIpBlacklist(teamId) {
  const { rows } = await pool.query(
    `SELECT * FROM ip_blacklist WHERE team_id = $1 ORDER BY created_at DESC, id DESC`,
    [teamId]
  );
  return rows.map(publicBlacklistItem);
}

async function addIpBlacklist({ teamId, ip, reason, actorType, actorId }) {
  const { rows } = await pool.query(
    `INSERT INTO ip_blacklist (team_id, ip, reason, created_by_type, created_by_id)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (team_id, ip)
     DO UPDATE SET reason = EXCLUDED.reason
     RETURNING *`,
    [teamId, ip, reason || '', actorType, actorId]
  );
  return publicBlacklistItem(rows[0]);
}

async function removeIpBlacklist(teamId, id) {
  const { rows } = await pool.query(
    `DELETE FROM ip_blacklist WHERE id = $1 AND team_id = $2 RETURNING id`,
    [id, teamId]
  );
  return rows[0] || null;
}

module.exports = {
  PUBLIC_ORIGIN,
  UPLOAD_DIR,
  chatUrl,
  embedCode,
  operatorUrl,
  publicAvatar,
  publicAvatarOriginal,
  teamPublicProfile,
  teamPublicProfileResolved,
  agentPublicProfile,
  publicAgent,
  publicChannelView,
  collectSplashUpdates,
  collectWelcomeUpdates,
  publicWelcome,
  sendWelcomeMessages,
  prepareMessageContent,
  publicServiceHours,
  collectServiceHoursUpdates,
  isOnlineNow,
  MSG_TYPES,
  serializeMessage,
  uniqueSlug,
  countEnabledAgents,
  canCreateSeat,
  getChannelBySlug,
  getChannelByHost,
  requestHost,
  normalizeDomain,
  withAgentDomain,
  publicAgentResolved,
  publicAgentsResolved,
  listTeamDomains,
  assignTeamDomain,
  listAdminDomains,
  allocateTeamDomain,
  removeTeamDomain,
  touchVisitorDevice,
  getOrCreateConversation,
  collectEntryUrl,
  rememberEntryUrl,
  visibleEntryUrl,
  getOwnEntryDomains,
  invalidateOwnEntryCache,
  conversationForStaff,
  publicConversation,
  listConversations,
  listMessages,
  insertMessage,
  setConversationClosed,
  hideConversationForStaff,
  hideAllConversationsForStaff,
  recallMessage,
  markVisitorRead,
  markStaffRead,
  upsertRemark,
  normalizeReservedName,
  normalizeReservedPhone,
  publicReserve,
  getVisitorReserve,
  saveVisitorReserve,
  sendWelcomeIfNeeded,
  saveUploadFile,
  genVisitorPublicId,
  uniqueVisitorPublicId,
  isIpBlocked,
  listIpBlacklist,
  addIpBlacklist,
  removeIpBlacklist,
};
