const express = require('express');
const { resolveEntry } = require('../lib/portal');
const { renderMessagePage } = require('../lib/deploy');
const { pool } = require('../db/pool');
const domainPool = require('../lib/domain-pool');

const router = express.Router();

const ORIGIN = process.env.PUBLIC_ORIGIN || 'https://hzx188.cc';
const VISITOR_ORIGIN = (process.env.VISITOR_ORIGIN || 'http://191.124.5.95').replace(/\/$/, '');

function escapeHtml(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function absUrl(p) {
  if (!p) return '';
  if (/^https?:\/\//i.test(p)) return p;
  return ORIGIN + (p.charAt(0) === '/' ? '' : '/') + p;
}

/** 按 slug 找目标客服，不做到域名校验（入口页统一在主域） */
async function loadTarget(slug) {
  const t = await pool.query(
    `SELECT id, username, cs_nickname, cs_avatar, chat_slug, status
       FROM users WHERE chat_slug = $1 AND role = 'user' AND status = 'enabled'`,
    [slug]
  );
  if (t.rows[0]) {
    const row = t.rows[0];
    let host = '';
    try {
      host = await domainPool.hostForTeam(row.id);
    } catch (err) {
      console.error('[domain-pool] portal team', err && err.message);
    }
    return {
      type: 'team',
      name: row.cs_nickname || row.username,
      avatar: row.cs_avatar || '',
      chatUrl: host ? `https://${host}` : `${VISITOR_ORIGIN}/c/${slug}`,
    };
  }
  const a = await pool.query(
    `SELECT a.*, u.status AS team_status
       FROM agents a JOIN users u ON u.id = a.team_id
      WHERE a.chat_slug = $1`,
    [slug]
  );
  const agent = a.rows[0];
  if (!agent || agent.status !== 'enabled' || agent.team_status !== 'enabled') return null;
  const d = await pool.query(`SELECT domain FROM team_domains WHERE agent_id = $1`, [agent.id]);
  let host = d.rows[0] && d.rows[0].domain;
  if (!host) {
    try {
      host = await domainPool.hostForAgent(agent.id);
    } catch (err) {
      console.error('[domain-pool] portal agent', err && err.message);
    }
  }
  return {
    type: 'agent',
    name: agent.cs_nickname || agent.name || slug,
    avatar: agent.cs_avatar || '',
    chatUrl: host ? `https://${host}` : `${VISITOR_ORIGIN}/c/${slug}`,
  };
}

/** 公开入口：/api/portal/:slug */
router.get('/:slug', async (req, res) => {
  try {
    const result = await resolveEntry(req.params.slug);
    if (result.error) {
      return renderMessagePage(res, result.error, '无法打开', result.message, { embeddable: true });
    }
    const row = result.row;

    // 自定义跳转：jump_url 支持多行，每行一个，访问时随机挑一条
    if (row.jump_url) {
      const chatTarget = encodeURIComponent(`${VISITOR_ORIGIN}/c/${row.target_slug}`);
      const list = String(row.jump_url)
        .split(/\r?\n/)
        .map((x) => x.trim().replace(/\{TARGET\}/g, chatTarget))
        .filter((x) => /^https?:\/\//i.test(x));
      if (list.length) {
        const pick = list[Math.floor(Math.random() * list.length)];
        res.setHeader('Cache-Control', 'no-store');
        return res.redirect(302, pick);
      }
    }

    if (!row.target_slug) {
      return renderMessagePage(res, 404, '无法打开', '该入口未配置跳转链接', { embeddable: true });
    }
    const target = await loadTarget(row.target_slug);
    if (!target) {
      return renderMessagePage(res, 404, '无法打开', '客服不存在或已停用', { embeddable: true });
    }

    const title = row.title || target.name || '在线咨询';
    const avatarUrl = absUrl(target.avatar);

    res.removeHeader('X-Frame-Options');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src * data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-src *; frame-ancestors *;"
    );
    res.type('html').send(`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;height:100%;background:#eef1f5;
    font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif}
  .wrap{display:flex;flex-direction:column;height:100vh;height:100dvh}
  .bar{flex:0 0 auto;display:flex;align-items:center;gap:10px;padding:11px 16px;
    background:#fff;border-bottom:1px solid #e6ecf2}
  .av{width:34px;height:34px;border-radius:50%;object-fit:cover;background:#dbe4ee;flex:0 0 auto}
  .meta{min-width:0;flex:1}
  .name{font-size:15px;font-weight:600;color:#1c2430;line-height:1.3;
    white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sub{font-size:11.5px;color:#8a97a6;margin-top:2px}
  .dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:#34c759;
    margin-right:5px;vertical-align:1px}
  .frame{flex:1 1 auto;border:0;width:100%;display:block;background:#fff}
</style>
</head>
<body>
<div class="wrap">
  <div class="bar">
    ${avatarUrl ? `<img class="av" src="${escapeHtml(avatarUrl)}" alt="" />` : ''}
    <div class="meta">
      <div class="name">${escapeHtml(target.name)}</div>
      <div class="sub"><span class="dot"></span>在线咨询 · 消息实时送达</div>
    </div>
  </div>
  <iframe class="frame" src="${escapeHtml(target.chatUrl)}" referrerpolicy="no-referrer" allowfullscreen></iframe>
</div>
</body>
</html>`);
  } catch (err) {
    console.error(err);
    renderMessagePage(res, 500, '服务器错误', '请稍后重试。', { embeddable: true });
  }
});

module.exports = router;


