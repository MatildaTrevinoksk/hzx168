'use strict';

/**
 * Netlify 部署：把一段落地 HTML 发布成一个 netlify.app 站点。
 *
 * 依赖：deploy_platforms.app_secret 里存 Netlify Personal Access Token
 *   Token 获取：app.netlify.com → User settings → Applications
 *              → Personal access tokens → New access token
 *
 * API：
 *   POST /api/v1/sites                创建站点
 *   POST /api/v1/sites/:id/deploys    上传 zip 部署
 */

const JSZip = require('jszip');

const API = 'https://api.netlify.com/api/v1';

function escapeHtml(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

/** 落地页：全屏 iframe 内嵌客服页（不做跳转） */
function landingHtml(chatUrl, title) {
  const url = String(chatUrl || '');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>${escapeHtml(title || '在线咨询')}</title>
<meta name="robots" content="noindex,nofollow">
<style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:100%;height:100%;overflow:hidden;background:#fff}
#mainFrame{position:fixed;inset:0;width:100%;height:100%;border:0;display:block;background:#fff}
</style>
</head>
<body>
<iframe id="mainFrame" src="${escapeHtml(url)}" allow="*" allowfullscreen referrerpolicy="no-referrer"></iframe>
</body>
</html>`;
}

async function call(token, path, options = {}) {
  const res = await fetch(API + path, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Netlify ${res.status}: ${text.slice(0, 180)}`);
  }
  try {
    return JSON.parse(text);
  } catch (_) {
    return {};
  }
}

/**
 * @param {object} p
 * @param {string} p.token     Netlify PAT
 * @param {string} p.chatUrl   要跳转的目标地址
 * @param {string} [p.title]   页面标题
 * @param {string} [p.siteName] 站点名（可选，重复会失败，建议留空）
 * @returns {Promise<{siteId:string,url:string,deployId:string}>}
 */
async function deploySite({ token, chatUrl, title, siteName, siteId }) {
  if (!token) throw new Error('未配置 Netlify Token');
  if (!chatUrl) throw new Error('缺少跳转目标');

  const html = landingHtml(chatUrl, title);

  const zip = new JSZip();
  zip.file('index.html', html);
  // Netlify 把单文件 zip 部署成根路径 "/"（无扩展名 → text/plain，meta refresh 不生效）
  // 加 _headers 强制 HTML 类型，同时放一个 404.html 让 zip 变成多文件
  zip.file('_headers', '/*\n  Content-Type: text/html; charset=utf-8\n  Cache-Control: public, max-age=0, must-revalidate\n');
  zip.file('404.html', html);
  const buf = await zip.generateAsync({ type: 'nodebuffer' });

  let site;
  if (siteId) {
    // 复用已有站点：URL 不变，只是重新部署内容
    site = await call(token, `/sites/${siteId}`);
  } else {
    // 站点名被占用时（422/409）换一个重试，最多 5 次
    let lastErr = null;
    let name = siteName;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const payload = {};
        if (name) payload.name = name;
        site = await call(token, '/sites', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        if (!/name|taken|exist|422|409/i.test(e.message)) throw e;
        name = randomSiteName();
      }
    }
    if (lastErr) throw lastErr;
  }

  // Pro/Enterprise 团队默认开启 SSO 登录保护，站点会返回 401
  // 每次部署前确保关闭，保证落地页公开可访问
  await call(token, `/sites/${site.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sso_login: false, password: null }),
  }).catch((e) => {
    console.warn('[netlify] 关闭站点访问保护失败:', e.message);
  });

  const deploy = await call(token, `/sites/${site.id}/deploys`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/zip' },
    body: buf,
  });

  const url =
    deploy.ssl_url ||
    deploy.deploy_ssl_url ||
    site.ssl_url ||
    (site.default_domain ? `https://${site.default_domain}` : '');

  return { siteId: site.id, deployId: deploy.id || '', url };
}

/** 校验 token 是否可用 */
async function checkToken(token) {
  if (!token) return { ok: false, message: '未配置 Token' };
  try {
    const me = await call(token, '/user');
    return { ok: true, email: me.email || '', name: me.full_name || '' };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

function randomSiteName() {
  // 只用 6 位小写字母+数字，不带任何前缀
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let name = '';
  for (let i = 0; i < 6; i += 1) {
    name += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return name;
}

/** 按名字查站点（用于绑定已有站点） */
async function findSite(token, name) {
  if (!token) throw new Error('未配置 Netlify Token');
  const qs = name ? `?name=${encodeURIComponent(name)}` : '';
  const list = await call(token, `/sites${qs}`);
  const arr = Array.isArray(list) ? list : [];
  return (
    arr.find((s) => s.name === name) ||
    arr.find((s) => s.default_domain === name) ||
    arr[0] ||
    null
  );
}

module.exports = { deploySite, checkToken, landingHtml, randomSiteName, findSite };
