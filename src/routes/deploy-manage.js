const express = require('express');
const QRCode = require('qrcode');
const { pool } = require('../db/pool');
const { publishChat } = require('../lib/qwen-deploy');

const router = express.Router();

const SECRET = process.env.DEPLOY_SECRET || '34dd9ab41add8c7f';

function ok(res, data, message) {
  res.json({ code: 0, message: message || 'ok', data });
}
function fail(res, code, message) {
  res.status(code).json({ code, message });
}

function needSecret(req, res, next) {
  const got = req.query.secret || req.headers['x-deploy-secret'] || (req.body && req.body.secret);
  if (got !== SECRET) return fail(res, 403, '无权限');
  next();
}

function escapeHtml(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

async function loadLinks() {
  const { rows } = await pool.query(
    `SELECT l.*, a.display_name AS account_display, a.account_name, a.status AS account_status
       FROM deploy_links l
       JOIN hosted_accounts a ON a.id = l.hosted_account_id
      ORDER BY l.id DESC
      LIMIT 100`
  );
  return rows;
}

function publicRow(r, origin) {
  return {
    id: r.id,
    title: r.title || '',
    platform: r.platform,
    accountName: r.account_display || r.account_name || '',
    ownerType: r.owner_type,
    chatUrl: r.chat_url,
    publicId: r.public_id,
    embedUrl: `${origin}/api/deploy/go/${r.public_id}`,
    status: r.status,
    publishStatus: r.publish_status || 'idle',
    publishError: r.publish_error || '',
    qwenShareUrl: r.qwen_share_url || '',
    qwenSessionUrl: r.qwen_session_id ? `https://www.qianwen.com/chat/${r.qwen_session_id}` : '',
    publishedAt: r.published_to_platform_at,
    createdAt: r.created_at,
  };
}

/** 列表 */
router.get('/manage/links', needSecret, async (req, res) => {
  try {
    const origin = process.env.PUBLIC_ORIGIN || 'https://hzx168.cc';
    const rows = await loadLinks();
    ok(res, { list: rows.map((r) => publicRow(r, origin)) });
  } catch (err) {
    console.error(err);
    fail(res, 500, '读取失败');
  }
});

/** 发布到千问 */
router.post('/manage/links/:id/publish', needSecret, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return fail(res, 400, '参数不正确');
  try {
    const { rows } = await pool.query(
      `SELECT l.*, a.credentials, a.status AS account_status, a.platform AS account_platform
         FROM deploy_links l
         JOIN hosted_accounts a ON a.id = l.hosted_account_id
        WHERE l.id = $1`,
      [id]
    );
    const row = rows[0];
    if (!row) return fail(res, 404, '部署链接不存在');
    if (row.publish_status === 'publishing') return fail(res, 409, '正在发布中，请稍候');
    if (row.account_status !== 'enabled') return fail(res, 400, '托管账号已停用');
    if (!row.credentials) return fail(res, 400, '托管账号缺少登录态，请重新扫码托管');

    await pool.query(
      `UPDATE deploy_links SET publish_status='publishing', publish_error='', updated_at=NOW() WHERE id=$1`,
      [id]
    );

    const origin = process.env.PUBLIC_ORIGIN || 'https://hzx168.cc';
    const chatUrl = `${origin}/api/deploy/go/${row.public_id}`;

    publishChat({
      credentials: row.credentials,
      chatUrl,
      title: row.title || '在线客服',
    })
      .then(async (r) => {
        await pool.query(
          `UPDATE deploy_links
              SET qwen_share_url=$1, qwen_share_id=$2, qwen_session_id=$3,
                  publish_status='published', publish_error='',
                  published_to_platform_at=NOW(), updated_at=NOW()
            WHERE id=$4`,
          [r.shareUrl, r.shareId, r.sessionId, id]
        );
        console.log('[deploy-publish] ok link=' + id + ' ' + r.shareUrl);
      })
      .catch(async (err) => {
        console.error('[deploy-publish] failed link=' + id + ':', err && err.message);
        await pool.query(
          `UPDATE deploy_links SET publish_status='failed', publish_error=$1, updated_at=NOW() WHERE id=$2`,
          [String((err && err.message) || err).slice(0, 250), id]
        ).catch(() => {});
      });

    return ok(res, { id, publishStatus: 'publishing' }, '已开始发布，约 20~40 秒');
  } catch (err) {
    console.error(err);
    fail(res, 500, '发布失败');
  }
});

/** 管理页 */
router.get('/manage', needSecret, async (req, res) => {
  const origin = process.env.PUBLIC_ORIGIN || 'https://hzx168.cc';
  let rows = [];
  try {
    rows = await loadLinks();
  } catch (_) {}
  const list = rows.map((r) => publicRow(r, origin));

  res.type('html').send(`<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>部署链接 · 千问托管</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f4f7f7;color:#1f2a2a;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.wrap{max-width:960px;margin:0 auto;padding:26px 18px 60px}
h1{font-size:20px;margin:0 0 4px}
.sub{color:#6b7c7c;font-size:13px;margin:0 0 22px}
.card{background:#fff;border-radius:14px;padding:18px;margin-bottom:14px;box-shadow:0 4px 18px rgba(14,143,130,.07)}
.top{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px}
.title{font-weight:600}
.tag{font-size:12px;padding:3px 9px;border-radius:999px;background:#e8f5f3;color:#0e8f82}
.tag.warn{background:#fff4e5;color:#b76a00}
.tag.err{background:#fdecea;color:#c4453c}
.row{display:flex;gap:8px;align-items:center;margin-top:8px;font-size:13px;flex-wrap:wrap}
.k{color:#8b9a9a;min-width:74px}
.v{color:#1f2a2a;word-break:break-all}
.v a{color:#0e8f82;text-decoration:none}
button{border:0;border-radius:8px;background:#0e8f82;color:#fff;font-size:13px;padding:8px 14px;cursor:pointer}
button[disabled]{background:#9bbfbb;cursor:not-allowed}
button.ghost{background:#eef4f3;color:#0e8f82}
.empty{color:#8b9a9a;text-align:center;padding:40px 0}
</style></head><body><div class="wrap">
<h1>部署链接 · 千问托管</h1>
<p class="sub">点「发布到千问」会用托管账号在千问建一条对话并生成分享链接，约 20~40 秒。</p>
${list.length === 0 ? '<div class="empty">还没有部署链接。先在后台「部署链接」里新建一条。</div>' : ''}
${list.map((r) => `
<div class="card">
  <div class="top">
    <span class="title">${escapeHtml(r.title || '(未命名)')}</span>
    <span class="tag">${escapeHtml(r.platform)}</span>
    <span class="tag">${escapeHtml(r.accountName)}</span>
    <span class="tag ${r.publishStatus === 'failed' ? 'err' : r.publishStatus === 'published' ? '' : 'warn'}" data-status="${r.id}">
      ${r.publishStatus === 'published' ? '已发布' : r.publishStatus === 'publishing' ? '发布中…' : r.publishStatus === 'failed' ? '发布失败' : '未发布'}
    </span>
  </div>
  <div class="row"><span class="k">客服短链</span><span class="v"><a href="${escapeHtml(r.embedUrl)}" target="_blank">${escapeHtml(r.embedUrl)}</a></span></div>
  <div class="row"><span class="k">千问链接</span><span class="v" data-share="${r.id}">${
    r.qwenShareUrl ? `<a href="${escapeHtml(r.qwenShareUrl)}" target="_blank">${escapeHtml(r.qwenShareUrl)}</a>` : '—'
  }</span></div>
  ${r.publishError ? `<div class="row"><span class="k">错误</span><span class="v" style="color:#c4453c">${escapeHtml(r.publishError)}</span></div>` : ''}
  <div class="row" style="margin-top:12px">
    <button data-publish="${r.id}" ${r.publishStatus === 'publishing' ? 'disabled' : ''}>
      ${r.qwenShareUrl ? '重新发布' : '发布到千问'}
    </button>
    ${r.qwenShareUrl ? `<button class="ghost" data-copy="${escapeHtml(r.qwenShareUrl)}">复制千问链接</button>` : ''}
    <button class="ghost" data-copy="${escapeHtml(r.embedUrl)}">复制短链</button>
  </div>
</div>`).join('')}
</div>
<script>
const SECRET = ${JSON.stringify(SECRET)};
document.addEventListener('click', async (e) => {
  const pub = e.target.closest('[data-publish]');
  if (pub) {
    pub.disabled = true; pub.textContent = '发布中…';
    const id = pub.dataset.publish;
    const r = await fetch('/api/deploy/manage/links/' + id + '/publish?secret=' + encodeURIComponent(SECRET), { method:'POST' });
    const j = await r.json();
    if (j.code !== 0) { alert(j.message || '发布失败'); pub.disabled = false; pub.textContent = '重试'; return; }
    poll(id);
    return;
  }
  const cp = e.target.closest('[data-copy]');
  if (cp) {
    navigator.clipboard.writeText(cp.dataset.copy).then(() => {
      const t = cp.textContent; cp.textContent = '已复制'; setTimeout(() => cp.textContent = t, 1200);
    });
  }
});
async function poll(id){
  for (let i=0;i<40;i++){
    await new Promise(r=>setTimeout(r,2000));
    const r = await fetch('/api/deploy/manage/links?secret=' + encodeURIComponent(SECRET));
    const j = await r.json();
    const item = (j.data && j.data.list || []).find(x=>String(x.id)===String(id));
    if (!item) continue;
    const tag = document.querySelector('[data-status="'+id+'"]');
    if (tag) {
      tag.textContent = item.publishStatus==='published'?'已发布':item.publishStatus==='publishing'?'发布中…':item.publishStatus==='failed'?'发布失败':'未发布';
      tag.className = 'tag ' + (item.publishStatus==='failed'?'err':item.publishStatus==='published'?'':'warn');
    }
    if (item.publishStatus === 'published' || item.publishStatus === 'failed') { location.reload(); return; }
  }
  location.reload();
}
</script>
</body></html>`);
});

module.exports = router;
