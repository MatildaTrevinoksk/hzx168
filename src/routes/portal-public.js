const express = require('express');
const { resolveEntry } = require('../lib/portal');
const { renderMessagePage } = require('../lib/deploy');
const { pool } = require('../db/pool');
const domainPool = require('../lib/domain-pool');

const router = express.Router();

const ORIGIN = (process.env.PUBLIC_ORIGIN || 'https://hzx188.cc').replace(/\/$/, '');
const VISITOR_ORIGIN = (process.env.VISITOR_ORIGIN || 'https://hzx188.cc').replace(/\/$/, '');
const WEINAN_PREFIX = 'https://zwfw.shaanxi.gov.cn/capi/auth/logout?redirectUrl=';
const LEGACY_VISITOR_HOSTS = new Set(['191.124.5.95', '127.0.0.1', 'localhost']);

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

/** Unwrap Weinan shell and upgrade insecure legacy visitor URLs to HTTPS native. */
function normalizeJumpDestination(raw) {
  let text = String(raw || '').trim();
  if (!text) return '';
  for (let i = 0; i < 3; i += 1) {
    if (text.toLowerCase().startsWith(WEINAN_PREFIX.toLowerCase())) {
      const encoded = text.slice(WEINAN_PREFIX.length);
      try {
        text = decodeURIComponent(encoded);
      } catch (_) {
        break;
      }
      continue;
    }
    break;
  }
  try {
    const u = new URL(text);
    const host = u.hostname.toLowerCase();
    if (LEGACY_VISITOR_HOSTS.has(host) || (u.protocol === 'http:' && host === '191.124.5.95')) {
      const path = u.pathname || '/';
      return `${VISITOR_ORIGIN}${path}${u.search || ''}`;
    }
    if (u.protocol === 'http:' && /\.cc$|\.top$|\.com$/.test(host) && pathLooksLikeChat(u.pathname)) {
      u.protocol = 'https:';
      return u.toString().replace(/\/$/, '') === `${u.origin}` ? u.origin : u.toString();
    }
    return text;
  } catch (_) {
    return text;
  }
}

function pathLooksLikeChat(pathname) {
  return /^\/c\/[A-Za-z0-9_-]+\/?$/.test(String(pathname || ''));
}

function isChatLikeDestination(url, targetSlug) {
  const text = String(url || '');
  try {
    const u = new URL(text);
    if (pathLooksLikeChat(u.pathname)) return true;
    if (targetSlug && u.pathname.includes(targetSlug)) return true;
    // pool third-level hosts used as native chat sites
    const host = u.hostname.toLowerCase();
    if (host.endsWith('.app-fanya.com') || host.endsWith('.top') || host.includes('chcn-') || host.includes('fanya') || host.includes('bggame') || host.includes('jiangnan') || host.includes('milansport')) {
      return true;
    }
  } catch (_) {}
  return false;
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
      const chatTarget = encodeURIComponent(`${VISITOR_ORIGIN}/c/${row.target_slug || ''}`);
      const list = String(row.jump_url)
        .split(/\r?\n/)
        .map((x) => x.trim().replace(/\{TARGET\}/g, chatTarget))
        .map((x) => normalizeJumpDestination(x))
        .filter((x) => /^https?:\/\//i.test(x));

      if (list.length) {
        const pick = list[Math.floor(Math.random() * list.length)];
        // 对话类入口：有 target_slug 且 jump 目标仍是对话页/池域名时，改走原生客服页
        if (row.target_slug && isChatLikeDestination(pick, row.target_slug)) {
          const target = await loadTarget(row.target_slug);
          if (target && target.chatUrl) {
            res.setHeader('Cache-Control', 'no-store');
            return res.redirect(302, target.chatUrl);
          }
        }
        // 无 target_slug 但 jump 已是原生 HTTPS 对话站（如 dg5），直接顶层打开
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

    // Top-level redirect to native chat URL (no iframe shell) so microphone works.
    res.setHeader('Cache-Control', 'no-store');
    return res.redirect(302, target.chatUrl);
  } catch (err) {
    console.error(err);
    renderMessagePage(res, 500, '服务器错误', '请稍后重试。', { embeddable: true });
  }
});

module.exports = router;
