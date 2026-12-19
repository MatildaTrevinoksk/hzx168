'use strict';

/**
 * 自动建站：Nginx 虚拟主机 + Let's Encrypt 证书。
 *
 * 两种模式：
 *   embed      站点首页用 iframe 内嵌客服页（http://191.124.5.95/c/{slug}）
 *   standalone 直接 302 到客服页（独立打开，不套 iframe）
 *
 * 流程：建目录 → 写 index.html → 写 nginx conf → certbot 签证书 → reload
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const dns = require('dns').promises;
const { pool } = require('../db/pool');

const run = promisify(execFile);

const SITE_ROOT = '/var/www/sites';
const NGINX_CONF_DIR = '/etc/nginx/conf.d';
const ACME_WEBROOT = '/var/www/acme';
const MAIN_HOST = 'hzx188.cc';

/** 微信拦截后废弃：与 offline / failed 分开 */
const STATUS_WECHAT_BLOCKED = 'wechat_blocked';
const STATUS_WECHAT_CONTINUE = 'wechat_continue';
const ERROR_WECHAT_BLOCKED = '微信已停止访问';
const ERROR_WECHAT_CONTINUE = '微信提示继续访问';

async function getSetting(key, fallback = '') {
  const r = await pool.query('SELECT value FROM app_settings WHERE key = $1', [key]);
  return r.rows[0] ? r.rows[0].value : fallback;
}

async function setSetting(key, value) {
  await pool.query(
    `INSERT INTO app_settings (key, value) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, String(value ?? '')]
  );
}

/** 校验域名解析是否指向本机 */
async function checkResolve(domain, expectIp) {
  try {
    const addrs = await dns.resolve4(domain);
    return { ok: addrs.includes(expectIp), ips: addrs, expectIp };
  } catch (e) {
    return { ok: false, ips: [], expectIp, error: e.code || e.message };
  }
}

/**
 * 生成站点首页：加载同一个 SPA，但把路径改写成 /c/{slug}。
 * 效果：浏览器地址栏始终是客户自己的域名，页面直接渲染客服会话（不跳转、不套 iframe）。
 */
function buildIndexHtml({ domain, mode, embedUrl, chatSlug, splash }) {
  const slug = chatSlug || String(embedUrl || '').split('/c/')[1] || '';
  const mainHtml = '/var/www/huazhixiao/index.html';

  let base = '';
  try {
    base = fs.readFileSync(mainHtml, 'utf8');
  } catch (_) {
    base = '';
  }
  if (!base) {
    base = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>在线客服</title></head>' +
      '<body><div id="app"></div></body></html>';
  }

  // 标题彻底换成「在线客服」
  let html = base.replace(/<title>[^<]*<\/title>/i, '<title>在线客服</title>');
  if (!/<title>/i.test(html)) html = html.replace('</head>', '<title>在线客服</title>\n</head>');
  html = html.replace(/\s*<meta\s+name=["']description["'][^>]*>/gi, '');

  // 站点首帧不做额外装饰，开屏由前端 SplashScreen 负责
  return html;
}

function nginxConf({ domain, siteDir, withSsl, withWww = false }) {
  const names = withWww ? `${domain} www.${domain}` : domain;

  const proxyHeaders = [
    '        proxy_set_header Host $host;',
    '        proxy_set_header X-Real-IP $remote_addr;',
    '        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
    '        proxy_set_header X-Forwarded-Proto $scheme;',
    '        proxy_http_version 1.1;',
    '        proxy_set_header Upgrade $http_upgrade;',
    '        proxy_set_header Connection "upgrade";',
  ].join('\n');

  const body = [
    '',
    '    root ' + siteDir + ';',
    '    index index.html;',
    '',
    '    location /assets/ {',
    '        alias /var/www/huazhixiao/assets/;',
    '        expires 7d;',
    '        access_log off;',
    '    }',
    '    location = /favicon.svg { alias /var/www/huazhixiao/favicon.svg; }',
    '    location = /icons.svg  { alias /var/www/huazhixiao/icons.svg; }',
    '',
    '    # 头像 / 上传文件',
    '    location /uploads/ {',
    '        alias /var/www/huazhixiao/uploads/;',
    '        expires 7d;',
    '        access_log off;',
    '    }',
    '',
    '    location /api/ {',
    '        proxy_pass http://127.0.0.1:3000;',
    proxyHeaders,
    '    }',
    '',
    '    location /ws {',
    '        proxy_pass http://127.0.0.1:3000;',
    proxyHeaders,
    '    }',
    '',
    '    location / {',
    '        try_files $uri /index.html;',
    '    }',
    '',
  ].join('\n');

  const acme = [
    '    location /.well-known/acme-challenge/ {',
    '        root ' + ACME_WEBROOT + ';',
    '        default_type "text/plain";',
    '    }',
  ].join('\n');

  if (!withSsl) {
    return 'server {\n    listen 80;\n    server_name ' + names + ';\n\n' + acme + '\n' + body + '}\n';
  }

  return [
    'server {',
    '    listen 80;',
    '    server_name ' + names + ';',
    '',
    acme,
    '',
    '    location / {',
    '        return 301 https://$host$request_uri;',
    '    }',
    '}',
    '',
    'server {',
    '    listen 443 ssl http2;',
    '    server_name ' + names + ';',
    body,
    '    ssl_certificate     /etc/letsencrypt/live/' + domain + '/fullchain.pem;',
    '    ssl_certificate_key /etc/letsencrypt/live/' + domain + '/privkey.pem;',
    '    ssl_protocols TLSv1.2 TLSv1.3;',
    '    ssl_ciphers HIGH:!aNULL:!MD5;',
    '    ssl_session_cache shared:SSL:10m;',
    '    add_header Strict-Transport-Security "max-age=31536000" always;',
    '}',
    '',
  ].join('\n');
}

async function issueCert(domain, email, opts = {}) {
  // www 只有在这种情况才一起签：显式要求，或者 www 确实解析到本机
  const args = [
    'certonly',
    '--webroot',
    '-w', ACME_WEBROOT,
    '-d', domain,
    '--non-interactive',
    '--agree-tos',
    '--keep-until-expiring',
    '-m', email || `admin@${MAIN_HOST}`,
  ];

  let withWww = !!opts.withWww;
  if (!withWww && opts.expectIp) {
    try {
      const ips = await dns.resolve4(`www.${domain}`);
      withWww = ips.includes(opts.expectIp);
    } catch (_) {
      withWww = false;
    }
  }
  if (withWww) args.push('-d', `www.${domain}`);

  const { stdout, stderr } = await run('certbot', args, { timeout: 180000 });
  return { stdout: String(stdout || '').slice(-800), stderr: String(stderr || '').slice(-800), withWww };
}

async function nginxTest() {
  await run('nginx', ['-t'], { timeout: 30000 });
}

async function nginxReload() {
  await run('systemctl', ['reload', 'nginx'], { timeout: 30000 });
}

function normalizeHost(domain) {
  return String(domain || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/\.$/, '');
}

function isMainHost(domain) {
  const host = normalizeHost(domain);
  return host === MAIN_HOST || host === 'www.' + MAIN_HOST;
}

function isWechatAbandoned(site) {
  const s = site && site.status;
  return s === STATUS_WECHAT_BLOCKED || s === STATUS_WECHAT_CONTINUE;
}

function assertNotWechatBlocked(site, action = '操作') {
  if (!isWechatAbandoned(site)) return;
  const why = site.status === STATUS_WECHAT_CONTINUE ? ERROR_WECHAT_CONTINUE : ERROR_WECHAT_BLOCKED;
  throw new Error(`${why}，已废弃，不能${action}`);
}

/** 拆除 Nginx / 目录 / 证书，不改 DB 状态 */
async function teardownAssets(site) {
  const domain = site.domain;
  const confPath = path.join(NGINX_CONF_DIR, `site-${domain}.conf`);
  const siteDir = path.join(SITE_ROOT, domain);

  try {
    if (fs.existsSync(confPath)) fs.unlinkSync(confPath);
  } catch (_) {}
  try {
    if (fs.existsSync(siteDir)) fs.rmSync(siteDir, { recursive: true, force: true });
  } catch (_) {}
  try {
    await run('certbot', ['delete', '--cert-name', domain, '--non-interactive'], { timeout: 60000 });
  } catch (_) {}

  try {
    await nginxTest();
    await nginxReload();
  } catch (_) {}
}

/**
 * 创建站点（异步执行，先标记 creating）
 * @param {object} opts { siteId }
 */
async function provision(siteId) {
  const r = await pool.query('SELECT * FROM user_sites WHERE id = $1', [siteId]);
  const site = r.rows[0];
  if (!site) throw new Error('站点不存在');
  assertNotWechatBlocked(site, '建站或重建');

  const domain = site.domain;
  const siteDir = path.join(SITE_ROOT, domain);
  const confPath = path.join(NGINX_CONF_DIR, `site-${domain}.conf`);
  const serverIp = await getSetting('server_ip', '');

  const mark = async (patch) => {
    const sets = [];
    const params = [];
    for (const [k, v] of Object.entries(patch)) {
      params.push(v);
      sets.push(`${k} = $${params.length}`);
    }
    params.push(siteId);
    await pool.query(`UPDATE user_sites SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length}`, params);
  };

  try {
    // 1) 解析校验
    if (serverIp) {
      const chk = await checkResolve(domain, serverIp);
      if (!chk.ok) {
        await mark({ status: 'failed', error: `域名未解析到 ${serverIp}（当前：${chk.ips.join(',') || chk.error || '无记录'}）` });
        return { ok: false, error: '域名未解析到本机' };
      }
    }

    // 2) 目录 + 首页
    fs.mkdirSync(siteDir, { recursive: true });
    fs.writeFileSync(path.join(siteDir, 'index.html'), buildIndexHtml({
      domain, mode: site.mode, embedUrl: site.embed_url, chatSlug: site.chat_slug,
    }), 'utf8');

    // 3) 先写 80 配置（www 是否包含，取决于解析）
    fs.mkdirSync(ACME_WEBROOT, { recursive: true });

    let withWww = false;
    if (serverIp) {
      try {
        const wwwIps = await dns.resolve4(`www.${domain}`);
        withWww = wwwIps.includes(serverIp);
      } catch (_) {
        withWww = false;
      }
    }
    fs.writeFileSync(confPath, nginxConf({ domain, siteDir, withSsl: false, withWww }), 'utf8');
    await nginxTest();
    await nginxReload();

    // 4) 签证书
    let sslOk = false;
    let sslErr = '';
    try {
      await mark({ ssl_status: 'pending' });
      await issueCert(domain, undefined, { expectIp: serverIp, withWww });
      sslOk = true;
    } catch (e) {
      sslErr = String(e.stderr || e.message || '').slice(-500);
      await mark({ ssl_status: 'error', error: '证书签发失败：' + sslErr });
    }

    // 5) 写 443 配置
    fs.writeFileSync(confPath, nginxConf({ domain, siteDir, withSsl: sslOk, withWww }), 'utf8');
    await nginxTest();
    await nginxReload();

    await mark({
      status: 'active',
      site_dir: siteDir,
      nginx_conf: confPath,
      ssl_status: sslOk ? 'active' : 'error',
      error: sslOk ? '' : sslErr,
    });
    return { ok: true, ssl: sslOk };
  } catch (e) {
    await mark({ status: 'failed', error: String(e.message || e).slice(0, 800) }).catch(() => {});
    return { ok: false, error: e.message };
  }
}

/** 删除站点（Nginx 配置 + 目录 + 证书） */
async function destroy(siteId) {
  const r = await pool.query('SELECT * FROM user_sites WHERE id = $1', [siteId]);
  const site = r.rows[0];
  if (!site) throw new Error('站点不存在');
  if (isMainHost(site.domain)) {
    throw new Error('主站 hzx188.cc 不能删除');
  }

  await teardownAssets(site);

  // 只停用，不删记录：域名保留在「我的站点」，之后可以重新建站
  // 若已是微信拦截/继续访问废弃，保持该状态，不回退成 offline
  if (isWechatAbandoned(site)) {
    const err = site.status === STATUS_WECHAT_CONTINUE ? ERROR_WECHAT_CONTINUE : ERROR_WECHAT_BLOCKED;
    await pool.query(
      `UPDATE user_sites
          SET ssl_status = 'none', site_dir = '', nginx_conf = '',
              error = $1, updated_at = now()
        WHERE id = $2`,
      [err, siteId]
    );
  } else {
    await pool.query(
      "UPDATE user_sites SET status = 'offline', ssl_status = 'none', site_dir = '', nginx_conf = '', updated_at = now() WHERE id = $1",
      [siteId]
    );
  }
  return { ok: true };
}

/**
 * 微信「停止访问」或「继续访问」后自动废弃：拆资产 + 对应状态和错误文案。
 * 列表行保留，不能再打开/建站/重建。
 * kind: 'stop' | 'continue'
 */
async function abandonForWechatBlock(siteId, { detail = '', kind = 'stop' } = {}) {
  const r = await pool.query('SELECT * FROM user_sites WHERE id = $1', [siteId]);
  const site = r.rows[0];
  if (!site) throw new Error('站点不存在');

  await teardownAssets(site);

  const isContinue = kind === 'continue';
  const status = isContinue ? STATUS_WECHAT_CONTINUE : STATUS_WECHAT_BLOCKED;
  const error = isContinue ? ERROR_WECHAT_CONTINUE : ERROR_WECHAT_BLOCKED;

  const upd = await pool.query(
    `UPDATE user_sites
        SET status = $1,
            error = $2,
            ssl_status = 'none',
            site_dir = '',
            nginx_conf = '',
            wechat_checked_at = now(),
            wechat_check_detail = $3,
            updated_at = now()
      WHERE id = $4
      RETURNING *`,
    [
      status,
      error,
      String(detail || '').slice(0, 500),
      siteId,
    ]
  );
  return upd.rows[0];
}

/** 绑定/重新绑定客服（只改记录，不建站） */
async function bindAgent(siteId, userId, agentId) {
  const cur = await pool.query('SELECT * FROM user_sites WHERE id = $1 AND user_id = $2', [siteId, userId]);
  if (!cur.rows[0]) throw new Error('站点不存在');
  assertNotWechatBlocked(cur.rows[0], '绑定客服');

  const ag = await pool.query(
    "SELECT chat_slug, name FROM agents WHERE id = $1 AND team_id = $2 AND status = 'enabled'",
    [Number(agentId), userId]
  );
  if (!ag.rows[0]) throw new Error('客服不存在或已停用');
  const slug = ag.rows[0].chat_slug;
  const url = `http://191.124.5.95/c/${slug}`;

  const r = await pool.query(
    `UPDATE user_sites
        SET chat_slug = $1, embed_url = $2,
            status = CASE WHEN status = 'active' THEN 'active' ELSE 'ready' END,
            updated_at = now()
      WHERE id = $3 AND user_id = $4
      RETURNING *`,
    [slug, url, siteId, userId]
  );
  if (!r.rows[0]) throw new Error('站点不存在');
  return { site: r.rows[0], agentName: ag.rows[0].name };
}

/** 建站（要求先绑客服） */
async function build(siteId, userId) {
  const r = await pool.query('SELECT * FROM user_sites WHERE id = $1 AND user_id = $2', [siteId, userId]);
  const site = r.rows[0];
  if (!site) throw new Error('站点不存在');
  assertNotWechatBlocked(site, '建站或重建');
  if (!site.chat_slug) throw new Error('请先绑定客服');
  if (site.status === 'offline') {
    await pool.query("UPDATE user_sites SET status = 'ready', error = '', updated_at = now() WHERE id = $1", [siteId]);
  }
  const res = await provision(siteId);
  return res;
}

/** 批量删站（保留域名记录，置为 offline） */
async function batchDestroy(siteIds, userId) {
  const ids = (siteIds || []).map(Number).filter(Number.isFinite);
  if (!ids.length) throw new Error('请选择站点');
  const out = { deleted: 0, skipped: 0, details: [] };
  for (const id of ids) {
    const r = await pool.query('SELECT * FROM user_sites WHERE id = $1 AND user_id = $2', [id, userId]);
    if (!r.rows[0]) { out.skipped += 1; continue; }
    if (isMainHost(r.rows[0].domain)) {
      out.skipped += 1;
      out.details.push({ id, domain: r.rows[0].domain, reason: '主站 hzx188.cc 不能删除' });
      continue;
    }
    try {
      await destroy(id);
      out.deleted += 1;
    } catch (e) {
      out.skipped += 1;
      out.details.push({ id, reason: e.message });
    }
  }
  return out;
}

async function listByUser(userId) {
  const r = await pool.query(
    `SELECT s.*, a.name AS agent_name
       FROM user_sites s
       LEFT JOIN agents a ON a.chat_slug = s.chat_slug AND a.team_id = s.user_id
      WHERE s.user_id = $1 AND s.status <> $2
      ORDER BY (s.status = 'offline'), (s.status IN ('wechat_blocked', 'wechat_continue')), s.id DESC`,
    [userId, 'deleted']
  );
  return r.rows;
}

async function listAll() {
  const r = await pool.query(
    `SELECT s.*, u.username, a.name AS agent_name FROM user_sites s
     LEFT JOIN users u ON u.id = s.user_id
     LEFT JOIN agents a ON a.chat_slug = s.chat_slug AND a.team_id = s.user_id
     WHERE s.status <> 'deleted' ORDER BY s.id DESC LIMIT 500`
  );
  return r.rows;
}

module.exports = {
  STATUS_WECHAT_BLOCKED,
  STATUS_WECHAT_CONTINUE,
  ERROR_WECHAT_BLOCKED,
  ERROR_WECHAT_CONTINUE,
  isWechatAbandoned,
  isMainHost,
  MAIN_HOST,
  bindAgent,
  build,
  batchDestroy,
  SITE_ROOT,
  NGINX_CONF_DIR,
  ACME_WEBROOT,
  buildIndexHtml,
  nginxConf,
  checkResolve,
  issueCert,
  provision,
  destroy,
  abandonForWechatBlock,
  assertNotWechatBlocked,
  listByUser,
  listAll,
  getSetting,
  setSetting,
};
