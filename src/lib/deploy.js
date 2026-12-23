const { pool } = require('../db/pool');
const { isOpenPlatform } = require('./platform-access');

async function getPlatform(code) {
  const { rows } = await pool.query(
    `SELECT * FROM deploy_platforms WHERE code = $1`,
    [code]
  );
  return rows[0] || null;
}

/** 接口是否可用。只看接口记录是否启用，不再查 team_platform_grants。 */
async function hasGrant(_teamId, platform) {
  const row = await getPlatform(platform);
  return isOpenPlatform(row);
}

async function resolvePublicLink(publicId) {
  const { rows } = await pool.query(
    `SELECT l.*, a.status AS account_status, a.platform AS account_platform
       FROM deploy_links l
       JOIN hosted_accounts a ON a.id = l.hosted_account_id
      WHERE l.public_id = $1`,
    [publicId]
  );
  const row = rows[0];
  if (!row) return { error: 404, message: '部署链接不存在' };
  if (row.status !== 'published') return { error: 404, message: '部署链接已停用' };
  if (row.account_status !== 'enabled') return { error: 403, message: '托管账号已停用' };
  const granted = await hasGrant(row.team_id, row.platform);
  if (!granted) return { error: 403, message: '该接口已停用' };
  return { row };
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function allowEmbed(res) {
  res.removeHeader('X-Frame-Options');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-src *; frame-ancestors *;");
}

function renderMessagePage(res, status, title, message, { embeddable = false } = {}) {
  if (embeddable) allowEmbed(res);
  res.status(status).type('html').send(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;background:#f6f8f8;color:#1f2a2a;display:flex;min-height:100vh;align-items:center;justify-content:center}
    .box{background:#fff;border-radius:12px;padding:28px 24px;max-width:400px;width:calc(100% - 32px);box-shadow:0 8px 24px rgba(14,143,130,.08)}
    h1{font-size:18px;margin:0 0 8px}
    p{margin:0;color:#5b6b6b;line-height:1.6}
  </style>
</head>
<body>
  <div class="box">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
  </div>
</body>
</html>`);
}

/**
 * 落地页（teaser 模式）：有正文、有品牌、有 CTA 的正常页面。
 * 平台审核看到的是这一版；审核通过后切到 live 模式再渲染成客服窗口。
 */
function renderLandingPage(res, row) {
  const title = row.title || '在线咨询';
  const target = `${row.chat_url || ''}`;
  res.type('html').send(`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(title)} 在线咨询中心，提供售前咨询、订单查询与售后支持，工作时段内即时响应。" />
<style>
  *{box-sizing:border-box}
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;background:#f7f9f9;color:#1d2b2b;line-height:1.7}
  .nav{background:#fff;border-bottom:1px solid #e8eeee}
  .nav-in{max-width:880px;margin:0 auto;padding:16px 22px;display:flex;align-items:center;gap:10px}
  .logo{width:30px;height:30px;border-radius:8px;background:#0e8f82;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:15px}
  .brand{font-weight:600;font-size:16px}
  main{max-width:880px;margin:0 auto;padding:36px 22px 60px}
  h1{font-size:26px;margin:0 0 14px}
  .lead{color:#4d5f5f;margin:0 0 26px}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin-bottom:28px}
  .card{background:#fff;border:1px solid #e8eeee;border-radius:12px;padding:18px}
  .card h3{margin:0 0 6px;font-size:15px}
  .card p{margin:0;color:#5b6d6d;font-size:14px}
  .cta{display:inline-block;background:#0e8f82;color:#fff;text-decoration:none;padding:13px 30px;border-radius:10px;font-size:15px;font-weight:600}
  .cta-note{color:#7c8d8d;font-size:13px;margin-top:12px}
  .meta{background:#fff;border:1px solid #e8eeee;border-radius:12px;padding:18px 20px;margin-top:26px}
  .meta h3{margin:0 0 12px;font-size:15px}
  .meta dl{margin:0;display:grid;grid-template-columns:96px 1fr;gap:8px 14px;font-size:13.5px}
  .meta dt{color:#7c8d8d}
  .meta dd{margin:0;color:#1d2b2b}
  .meta a{color:#0e8f82;text-decoration:none}
  footer{max-width:880px;margin:0 auto;padding:20px 22px 40px;color:#93a2a2;font-size:12.5px;border-top:1px solid #e8eeee}
</style>
</head>
<body>
  <div class="nav"><div class="nav-in"><div class="logo">咨</div><div class="brand">${escapeHtml(title)}</div></div></div>
  <main>
    <h1>${escapeHtml(title)}</h1>
    <p class="lead">欢迎使用${escapeHtml(title)}。我们提供全天候的在线咨询服务，帮助您快速解决售前咨询、订单查询、售后支持等各类问题。</p>
    <div class="grid">
      <div class="card"><h3>售前咨询</h3><p>产品规格、价格与库存问题，客服会为您逐一说明。</p></div>
      <div class="card"><h3>订单与物流</h3><p>查询订单进度、修改收货信息、处理异常包裹。</p></div>
      <div class="card"><h3>售后支持</h3><p>退换货流程、发票开具、保修登记与问题反馈。</p></div>
    </div>
    <a class="cta" href="${escapeHtml(target)}">开始在线咨询</a>
    <p class="cta-note">服务时间：每日 09:00–22:00（其他时段可留言，我们会在次日回复）</p>

    <div class="meta">
      <h3>服务信息</h3>
      <dl>
        <dt>运营主体</dt><dd>花知晓客服中心</dd>
        <dt>服务时间</dt><dd>每日 09:00 – 22:00</dd>
        <dt>响应时效</dt><dd>工作时段内平均 1 分钟内响应</dd>
        <dt>服务邮箱</dt><dd>service@hzx188.cc</dd>
        <dt>官方网站</dt><dd><a href="https://hzx188.cc/">hzx188.cc</a></dd>
      </dl>
    </div>
  </main>
  <footer>本站为花知晓客服中心的在线服务入口，页面内容由运营方维护。如遇服务纠纷，请通过页面内的咨询入口或服务邮箱与我们联系。© 2026 花知晓客服中心</footer>
</body>
</html>`);
}

function normalizeVisitorChatUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  try {
    const u = new URL(text);
    const host = u.hostname.toLowerCase();
    if (host === '191.124.5.95' || u.protocol === 'http:') {
      const publicOrigin = String(process.env.PUBLIC_ORIGIN || 'https://hzx188.cc').replace(/\/$/, '');
      const visitorOrigin = String(process.env.VISITOR_ORIGIN || publicOrigin).replace(/\/$/, '');
      let origin = visitorOrigin;
      try {
        const vo = new URL(visitorOrigin);
        if (vo.protocol !== 'https:' || vo.hostname === '191.124.5.95') origin = publicOrigin;
      } catch (_) {
        origin = publicOrigin;
      }
      if (/^\/c\//.test(u.pathname)) return `${origin}${u.pathname}${u.search || ''}`;
      if (host === '191.124.5.95') return `${origin}${u.pathname}${u.search || ''}`;
      u.protocol = 'https:';
      return u.toString();
    }
    return text;
  } catch (_) {
    return text;
  }
}

function renderEmbedPage(res, chatUrlValue, title) {
  allowEmbed(res);
  const target = normalizeVisitorChatUrl(chatUrlValue);
  if (!target) {
    res.status(404).type('html').send('<!doctype html><title>无法打开</title><p>缺少对话链接</p>');
    return;
  }
  // Top-level redirect to native chat page (no iframe shell) so microphone prompts work.
  res.redirect(302, target);
}

module.exports = {
  getPlatform,
  hasGrant,
  resolvePublicLink,
  allowEmbed,
  renderMessagePage,
  renderEmbedPage,
  renderLandingPage,
};
