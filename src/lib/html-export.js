'use strict';

/**
 * 固定链接「下载 HTML」：生成一个可上传到其他平台/其他域名使用的客服 HTML 文件。
 *
 * 文件内容 = 线上访客页 index-visitor.html，但：
 * 1. 所有站内资源（/assets、/favicon.svg、通话脚本等）改成部署主站 origin 的绝对地址；
 * 2. 在应用脚本之前写入 window.__HZX_HTML_EXPORT__ = { slug, origin, domain }，
 *    前端据此用 hash 路由直接进入 /c/<该固定链接绑定客服的 slug>，并把接口、WebSocket、
 *    上传文件地址指向 origin。
 */

const fs = require('fs');
const path = require('path');
const { PUBLIC_ORIGIN } = require('./cs');

const WEB_ROOT = process.env.HZX_WEB_ROOT || '/var/www/huazhixiao';

function normalizeOrigin(value) {
  const text = String(value || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(text)) return '';
  return text;
}

/**
 * 导出文件要加载的主站地址，不写死任何部署域名：
 * - 配置了 PUBLIC_ORIGIN 时使用它；
 * - 否则按当前请求推断（经反向代理时取 X-Forwarded-Host / X-Forwarded-Proto 的第一个值）。
 */
function resolveExportOrigin(req) {
  const fromEnv = normalizeOrigin(process.env.PUBLIC_ORIGIN);
  if (fromEnv) return fromEnv;
  if (req && req.headers) {
    const first = (v) => String(v || '').split(',')[0].trim();
    const host = first(req.headers['x-forwarded-host']) || first(req.headers.host);
    const proto = (first(req.headers['x-forwarded-proto']) || (req.secure ? 'https' : req.protocol) || 'https').toLowerCase();
    const fromReq = normalizeOrigin((proto === 'http' ? 'http' : 'https') + '://' + host);
    if (fromReq) return fromReq;
  }
  return normalizeOrigin(PUBLIC_ORIGIN);
}

function escapeJs(value) {
  return JSON.stringify(String(value)).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}

function buildFixedLinkHtml({ slug, domain, origin }) {
  const ORIGIN = normalizeOrigin(origin);
  if (!ORIGIN) throw new Error('无法确定导出 HTML 的主站地址');
  const file = path.join(WEB_ROOT, 'index-visitor.html');
  let html = fs.readFileSync(file, 'utf8');
  html = html.replace(/\b(src|href)="\/(?!\/)/g, `$1="${ORIGIN}/`);
  html = html.replace(/<title>[^<]*<\/title>/, '<title>在线客服</title>');
  const cfg =
    '    <script>\n' +
    `      window.__HZX_HTML_EXPORT__ = { slug: ${escapeJs(slug)}, origin: ${escapeJs(ORIGIN)}, domain: ${escapeJs(domain)} };\n` +
    '      (function () {\n' +
    `        var target = '#/c/' + encodeURIComponent(${escapeJs(slug)});\n` +
    '        try {\n' +
    '          if (location.hash !== target) history.replaceState(null, \'\', location.pathname + location.search + target);\n' +
    '        } catch (e) {}\n' +
    '      })();\n' +
    '    </script>\n';
  const marker = '<script type="module"';
  const idx = html.indexOf(marker);
  if (idx < 0) throw new Error('访客页模板缺少应用脚本');
  html = html.slice(0, idx) + cfg + '    ' + html.slice(idx);
  html = `<!-- 固定链接 ${String(domain).replace(/--/g, '')} 的客服 HTML 文件，可上传到其他平台使用 -->\n` + html;
  return html;
}

module.exports = { buildFixedLinkHtml, resolveExportOrigin };
