'use strict';

/**
 * 微信根域名拦截检测（三态）。
 *
 * 判定按微信原文，不按第三方接口的 HTTP code / action / can_continue：
 *   - 未拦截：未出现拦截页文案
 *   - 继续访问：白页，含「继续访问」「请谨慎访问」「请确认是否继续访问」
 *     「非微信官方网页」「未完成ICP备案」「复制粘贴被拦截」
 *     「请长按网址复制后使用浏览器访问」「申请恢复访问」「已被微信拦截」等
 *   - 已拦截：仅红页「停止访问」/「已停止访问该网页」
 *
 * 1) 优先走能返回微信原文的检测接口（WECHAT_COPY_DETECT_URL，参数必须是 url）。
 * 2) 接口不可用时再试官方 shorturl / weixinbridge 拦截页 HTML。
 * 3) 自动废弃由 WECHAT_BLOCK_AUTO_ABANDON 控制，未开启时只检测不改站点状态。
 */

const { pool } = require('../db/pool');
const siteLib = require('./site');

const STATUS_WECHAT_BLOCKED = 'wechat_blocked';
const STATUS_WECHAT_CONTINUE = 'wechat_continue';
const ERROR_WECHAT_BLOCKED = '微信已停止访问';
const ERROR_WECHAT_CONTINUE = '微信提示继续访问';
const STATUS_LABEL_BLOCKED = '停止访问';
const STATUS_LABEL_CONTINUE = '继续访问';

const CHECK_INTERVAL_MS = Number(process.env.WECHAT_BLOCK_INTERVAL_MS || 15 * 60 * 1000);
const PER_DOMAIN_DELAY_MS = Number(process.env.WECHAT_BLOCK_DELAY_MS || 1500);
const FETCH_TIMEOUT_MS = Number(process.env.WECHAT_BLOCK_TIMEOUT_MS || 12000);
const COPY_DETECT_URL = String(process.env.WECHAT_COPY_DETECT_URL || '').trim();
const AUTO_ABANDON_ENABLED = String(process.env.WECHAT_BLOCK_AUTO_ABANDON || '').toLowerCase() === 'true';

function wantAutoAbandon(requested) {
  return AUTO_ABANDON_ENABLED && !!requested;
}

const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.49(0x18003127) NetType/WIFI Language/zh_CN';

let timer = null;
let running = false;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeApex(domain) {
  return String(domain || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/^www\./, '');
}

function apexHttpsUrl(domain) {
  const d = normalizeApex(domain);
  if (!d || !d.includes('.')) return null;
  return { domain: d, url: `https://${d}/` };
}

async function fetchRaw(url, { method = 'GET', headers = {} } = {}) {
  const ctrl = new AbortController();
  const timerId = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method,
      redirect: 'manual',
      signal: ctrl.signal,
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/json,*/*;q=0.8',
        ...headers,
      },
    });
    const text = await res.text().catch(() => '');
    return {
      ok: true,
      status: res.status,
      headers: res.headers,
      text,
    };
  } catch (e) {
    return {
      ok: false,
      error: e && e.name === 'AbortError' ? 'timeout' : String((e && e.message) || e),
    };
  } finally {
    clearTimeout(timerId);
  }
}

function headerLocation(headers) {
  if (!headers || typeof headers.get !== 'function') return '';
  return String(headers.get('location') || headers.get('Location') || '').trim();
}

function parseBridgeRedirect(text, headers) {
  const loc = headerLocation(headers);
  if (loc) return loc;
  const html = String(text || '');
  const m =
    html.match(/redirect\s*:\s*"([^"]+)"/i) ||
    html.match(/"redirect"\s*:\s*"([^"]+)"/i) ||
    html.match(/window\.cgiData\s*=\s*\{[^}]*redirect\s*:\s*"([^"]+)"/i);
  return m ? String(m[1]).trim() : '';
}

function isWechatInterceptUrl(redirectUrl) {
  const raw = String(redirectUrl || '');
  try {
    const u = new URL(raw, 'https://mp.weixinbridge.com');
    const host = String(u.hostname || '').toLowerCase();
    const pathQ = `${u.pathname || ''}${u.search || ''}`;
    if (/(^|\.)weixin110\.qq\.com$/i.test(host)) return true;
    if (/(^|\.)szsupport\.weixin\.qq\.com$/i.test(host)) return true;
    if (/mmspamsupport-bin|newredirectconfirmcgi/i.test(pathQ)) return true;
    return false;
  } catch (_) {
    return /weixin110\.qq\.com|szsupport\.weixin\.qq\.com|newredirectconfirmcgi/i.test(raw);
  }
}

function sameApexHost(redirectUrl, targetUrl) {
  try {
    const a = new URL(redirectUrl, 'https://mp.weixinbridge.com');
    const b = new URL(targetUrl);
    return normalizeApex(a.hostname) === normalizeApex(b.hostname);
  } catch (_) {
    return false;
  }
}

function extractCgiType(html) {
  const text = String(html || '');
  const block = text.match(/cgiData\s*=\s*(\{[\s\S]{0,5000}\})/);
  if (!block) return '';
  const m = block[1].match(/["']?type["']?\s*:\s*["']([^"']+)["']/i);
  return m ? String(m[1]).trim().toLowerCase() : '';
}

/** 白页（继续访问）文案，含无按钮白提示。不含「无法继续访问」这类否定句。 */
const CONTINUE_COPY_RE =
  /非微信官方网页|请确认是否继续访问|请确认是否继续|将要访问|请谨慎访问|无法确认该网页的安全性|该网站未完成ICP备案|未完成ICP备案|复制粘贴被拦截|诱导分享|请长按网址复制后使用浏览器访问|申请恢复访问|已被微信拦截/;
const STOP_COPY_RE = /已停止访问该网页|已停止访问该网址|已停止访问|停止访问该网页|停止访问/;

/**
 * 按微信原文三分：白页优先为继续访问，仅红页停止访问为已拦截。
 * 不使用第三方 HTTP code / action / can_continue。
 */
function classifyWechatCopy(text) {
  const t = String(text || '');
  if (CONTINUE_COPY_RE.test(t)) return 'continue';
  if (STOP_COPY_RE.test(t)) return 'blocked';
  return '';
}

/**
 * 根据 weixin110 落地页（及跳转参数）区分「继续访问」和「停止访问」。
 * 进了拦截页但无法识别文案时，按停止访问处理。
 */
function classifyInterceptPage(html, redirectUrl) {
  const text = String(html || '');
  let type = extractCgiType(text);
  try {
    const u = new URL(String(redirectUrl || ''), 'https://weixin110.qq.com');
    const qType = String(u.searchParams.get('type') || '').toLowerCase();
    if (qType) type = type || qType;
  } catch (_) {}

  const fromCopy = classifyWechatCopy(text);
  const continueHit =
    fromCopy === 'continue' ||
    (type !== 'block' &&
      /继续访问/.test(text) &&
      !/无法继续访问|不能继续访问|不可继续访问/.test(text) &&
      !STOP_COPY_RE.test(text));
  const stopHit = fromCopy === 'blocked';

  if (continueHit) return 'continue';
  if (type === 'block' || stopHit) return 'blocked';
  // 进了拦截页但文案未知：保守按停止访问，并依赖 detail 保留原文
  return 'blocked';
}

/** 从拦截页 HTML 抽一段可读原文，写入 detail（非第三方标签）。 */
function extractWechatCopy(html) {
  const text = String(html || '');
  const phrases = [
    '已停止访问该网页',
    '已停止访问该网址',
    '已停止访问',
    '停止访问该网页',
    '非微信官方网页，请确认是否继续访问',
    '非微信官方网页',
    '请确认是否继续访问',
    '无法确认该网页的安全性，请谨慎访问',
    '请谨慎访问',
    '该网站未完成ICP备案，无法确认其安全性',
    '未完成ICP备案',
    '复制粘贴被拦截',
    '请长按网址复制后使用浏览器访问',
    '诱导分享',
    '申请恢复访问',
    '已被微信拦截',
    '继续访问',
  ];
  for (const p of phrases) {
    if (text.includes(p)) return p;
  }
  const title = text.match(/<title>([^<]{2,80})<\/title>/i);
  if (title) return title[1].trim();
  const desc = text.match(/desc["']?\s*:\s*["']([^"']{2,120})["']/i);
  if (desc) return desc[1].trim();
  return '';
}

function withKind(result) {
  const state = (result && result.state) || 'unknown';
  const kind = state === 'blocked' ? 'stop' : state === 'continue' ? 'continue' : state;
  return { ...result, kind };
}

async function classifyFromInterceptRedirect(redirect, checkedUrl, provider) {
  const page = await fetchRaw(redirect);
  const html = page.ok ? page.text : '';
  const state = classifyInterceptPage(html, redirect);
  const copy = extractWechatCopy(html);
  return withKind({
    state,
    provider: provider || 'weixinbridge',
    detail:
      (copy ? `copy=${copy}; ` : '') +
      `redirect=${redirect} kind=${state === 'continue' ? 'continue' : 'stop'}`,
    checkedUrl,
    copy,
  });
}

/**
 * 调用能返回微信原文的检测接口。参数必须用 url=，不能用 domain=（后者会把探测地址拼错）。
 * 三分法只看返回的 status/description 原文，忽略 code / action / can_continue。
 */
async function checkCopyDetectApi(targetUrl) {
  if (!COPY_DETECT_URL) {
    return {
      state: 'unknown',
      provider: 'copyapi',
      detail: 'missing WECHAT_COPY_DETECT_URL',
      checkedUrl: targetUrl,
      kind: 'unknown',
    };
  }
  const apex = normalizeApex(targetUrl);
  const sep = COPY_DETECT_URL.includes('?') ? '&' : '?';
  const endpoint = COPY_DETECT_URL + sep + 'url=' + encodeURIComponent(apex);
  const r = await fetchRaw(endpoint);
  if (!r.ok) {
    return {
      state: 'unknown',
      provider: 'copyapi',
      detail: r.error || 'fetch failed',
      checkedUrl: targetUrl,
      kind: 'unknown',
    };
  }
  let j;
  try {
    j = JSON.parse(r.text);
  } catch (_) {
    return {
      state: 'unknown',
      provider: 'copyapi',
      detail: 'bad json: ' + String(r.text || '').slice(0, 160),
      checkedUrl: targetUrl,
      kind: 'unknown',
    };
  }
  if (!j || Number(j.code) === 400 || /不能为空|参数错误/.test(String(j.status || '') + String(j.msg || ''))) {
    return {
      state: 'unknown',
      provider: 'copyapi',
      detail: 'bad params: ' + String((j && (j.msg || j.status)) || r.text).slice(0, 160),
      checkedUrl: targetUrl,
      kind: 'unknown',
      raw: j,
    };
  }
  const copyText = [j.status, j.description, j.msg].filter(Boolean).join(' ');
  let state = classifyWechatCopy(copyText);
  if (!state) {
    if (j.action === 'normal' || String(j.status || '') === '正常') state = 'safe';
    else state = 'unknown';
  }
  const copy = extractWechatCopy(copyText) || String(j.status || '').trim();
  return withKind({
    state,
    provider: 'copyapi',
    detail:
      (copy ? `copy=${copy}; ` : '') +
      `status=${j.status || ''} action=${j.action || ''} http_code=${j.code}`,
    checkedUrl: targetUrl,
    copy,
    raw: {
      status: j.status,
      action: j.action,
      code: j.code,
      can_continue: j.can_continue,
    },
  });
}

async function checkUrlsec(targetUrl) {
  const api =
    'https://cgi.urlsec.qq.com/index.php?m=url&a=validUrl&url=' +
    encodeURIComponent(targetUrl);
  const r = await fetchRaw(api, {
    headers: { Referer: 'https://urlsec.qq.com/check.html' },
  });
  if (!r.ok) {
    return {
      state: 'unknown',
      provider: 'urlsec',
      detail: r.error || 'fetch failed',
      checkedUrl: targetUrl,
    };
  }
  let j;
  try {
    j = JSON.parse(r.text);
  } catch (_) {
    return {
      state: 'unknown',
      provider: 'urlsec',
      detail: 'bad json: ' + String(r.text || '').slice(0, 120),
      checkedUrl: targetUrl,
    };
  }
  const reCode = Number(j.reCode);
  if (reCode === 0) {
    return withKind({
      state: 'blocked',
      provider: 'urlsec',
      detail: `reCode=0 data=${j.data}`,
      checkedUrl: targetUrl,
      raw: j,
    });
  }
  if (reCode === -202) {
    return withKind({
      state: 'safe',
      provider: 'urlsec',
      detail: `reCode=-202 data=${j.data}`,
      checkedUrl: targetUrl,
      raw: j,
    });
  }
  return {
    state: 'unknown',
    provider: 'urlsec',
    detail: `reCode=${reCode} data=${j.data}`,
    checkedUrl: targetUrl,
    raw: j,
  };
}

/**
 * 用公众号 AppID/AppSecret 刷新 access_token（约 7200s），再 long2short，
 * 跟随短链拿到真实 weixin110 拦截页 HTML/cgiData。无权限时返回 unknown，不假装 safe。
 */
let cachedAccessToken = '';
let cachedAccessTokenExpiresAt = 0;
let tokenInflight = null;

async function fetchAccessToken() {
  const appid = String(process.env.WECHAT_APPID || '').trim();
  const secret = String(process.env.WECHAT_APP_SECRET || process.env.WECHAT_APPSECRET || '').trim();
  const staticTok = String(process.env.WECHAT_ACCESS_TOKEN || '').trim();
  if (!appid || !secret) {
    if (staticTok) return { ok: true, token: staticTok, source: 'env_static' };
    return { ok: false, detail: 'missing WECHAT_APPID/WECHAT_APP_SECRET' };
  }
  const now = Date.now();
  if (cachedAccessToken && now < cachedAccessTokenExpiresAt - 60_000) {
    return { ok: true, token: cachedAccessToken, source: 'cache' };
  }
  if (tokenInflight) return tokenInflight;
  tokenInflight = (async () => {
    const url =
      'https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=' +
      encodeURIComponent(appid) +
      '&secret=' +
      encodeURIComponent(secret);
    const ctrl = new AbortController();
    const timerId = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, { method: 'GET', signal: ctrl.signal, headers: { 'User-Agent': UA } });
      const j = await res.json().catch(() => null);
      if (j && j.access_token) {
        cachedAccessToken = String(j.access_token);
        const ttlSec = Number(j.expires_in) || 7200;
        cachedAccessTokenExpiresAt = Date.now() + ttlSec * 1000;
        return { ok: true, token: cachedAccessToken, source: 'api' };
      }
      const errcode = j && j.errcode;
      const errmsg = (j && j.errmsg) || 'token failed';
      cachedAccessToken = '';
      cachedAccessTokenExpiresAt = 0;
      return { ok: false, detail: `token errcode=${errcode} errmsg=${errmsg}` };
    } catch (e) {
      return { ok: false, detail: 'token fetch: ' + String((e && e.message) || e) };
    } finally {
      clearTimeout(timerId);
      tokenInflight = null;
    }
  })();
  return tokenInflight;
}

async function checkOfficialShortUrl(targetUrl) {
  const tok = await fetchAccessToken();
  if (!tok.ok) {
    return {
      state: 'unknown',
      provider: 'shorturl',
      detail: tok.detail || 'no access_token',
      checkedUrl: targetUrl,
      kind: 'unknown',
    };
  }
  const token = tok.token;
  const api = 'https://api.weixin.qq.com/cgi-bin/shorturl?access_token=' + encodeURIComponent(token);
  const ctrl = new AbortController();
  const timerId = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  let j;
  try {
    const res = await fetch(api, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
      body: JSON.stringify({ action: 'long2short', long_url: targetUrl }),
    });
    j = await res.json().catch(() => null);
  } catch (e) {
    return {
      state: 'unknown',
      provider: 'shorturl',
      detail: String((e && e.message) || e),
      checkedUrl: targetUrl,
      kind: 'unknown',
    };
  } finally {
    clearTimeout(timerId);
  }
  if (j && Number(j.errcode) && Number(j.errcode) !== 0) {
    // 40001：清缓存后让下次重刷；48001：账号无短链权限
    if (Number(j.errcode) === 40001) {
      cachedAccessToken = '';
      cachedAccessTokenExpiresAt = 0;
    }
    return {
      state: 'unknown',
      provider: 'shorturl',
      detail: `shorturl errcode=${j.errcode} errmsg=${j.errmsg || ''}`,
      checkedUrl: targetUrl,
      kind: 'unknown',
      raw: { errcode: j.errcode, errmsg: j.errmsg },
    };
  }
  const shortUrl = j && (j.short_url || j.shortUrl);
  if (!shortUrl) {
    return {
      state: 'unknown',
      provider: 'shorturl',
      detail: 'no short_url; body_keys=' + (j ? Object.keys(j).join(',') : 'null'),
      checkedUrl: targetUrl,
      kind: 'unknown',
    };
  }
  const followed = await fetchRaw(shortUrl);
  const loc = followed.ok ? parseBridgeRedirect(followed.text, followed.headers) : '';
  const finalUrl = loc || shortUrl;
  if (isWechatInterceptUrl(finalUrl) || (followed.ok && /weixin110\.qq\.com/i.test(followed.text || ''))) {
    const pageUrl = isWechatInterceptUrl(finalUrl) ? finalUrl : shortUrl;
    let html = followed.text || '';
    if (isWechatInterceptUrl(finalUrl) && loc) {
      const page = await fetchRaw(finalUrl);
      if (page.ok) html = page.text || html;
    }
    const state = classifyInterceptPage(html || '', pageUrl);
    const copy = extractWechatCopy(html);
    return withKind({
      state,
      provider: 'shorturl',
      detail:
        (copy ? `copy=${copy}; ` : '') +
        `short→${finalUrl} kind=${state === 'continue' ? 'continue' : 'stop'}`,
      checkedUrl: targetUrl,
      copy,
    });
  }
  return withKind({
    state: 'safe',
    provider: 'shorturl',
    detail: `short=${shortUrl}`,
    checkedUrl: targetUrl,
  });
}

/**
 * 检测一个根域名：safe / continue / blocked / unknown。
 */
async function checkTargetUrl(targetUrl) {
  const copyApi = await checkCopyDetectApi(targetUrl);
  if (copyApi && (copyApi.state === 'blocked' || copyApi.state === 'continue' || copyApi.state === 'safe' || copyApi.state === 'unknown')) {
    return copyApi;
  }
  return {
    state: 'unknown',
    provider: 'copyapi',
    detail: (copyApi && copyApi.detail) || 'copy api unavailable',
    checkedUrl: targetUrl,
    kind: 'unknown',
  };
}

async function checkDomain(domain) {
  const parsed = apexHttpsUrl(domain);
  if (!parsed) {
    return { state: 'unknown', provider: 'none', detail: 'invalid domain', kind: 'unknown' };
  }
  return checkTargetUrl(parsed.url);
}

/** Check a full hostname (third-level pool host included) with the same providers as checkDomain. */
async function checkHost(host) {
  const name = normalizeApex(host);
  if (!name || !name.includes('.') || name.includes('..')) {
    return { state: 'unknown', provider: 'none', detail: 'invalid host', kind: 'unknown', checkedUrl: '' };
  }
  return checkTargetUrl('https://' + name + '/');
}

async function recordCheck(siteId, result) {
  const state = String((result && result.state) || '');
  const allowed = new Set(['safe', 'continue', 'blocked', 'unknown']);
  await pool.query(
    `UPDATE user_sites
        SET wechat_checked_at = now(),
            wechat_check_detail = $1,
            wechat_check_state = $2,
            wechat_check_copy = $3,
            updated_at = now()
      WHERE id = $4`,
    [
      String((result && result.detail) || '').slice(0, 500),
      allowed.has(state) ? state : '',
      String((result && result.copy) || '').slice(0, 200),
      siteId,
    ]
  );
}

function interceptKind(result) {
  if (!result) return null;
  if (result.state === 'continue') return 'continue';
  if (result.state === 'blocked') return 'stop';
  return null;
}

function wantedStatus(kind) {
  return kind === 'continue' ? STATUS_WECHAT_CONTINUE : STATUS_WECHAT_BLOCKED;
}

/**
 * 「继续访问」或「停止访问」都自动废弃。
 */
async function abandonIfIntercepted(site, result) {
  const kind = interceptKind(result);
  if (!site || !kind) return { abandoned: false, site };
  if (site.status === wantedStatus(kind)) {
    await recordCheck(site.id, result);
    return { abandoned: false, already: true, site, result };
  }
  const updated = await siteLib.abandonForWechatBlock(site.id, {
    detail: result.detail || '',
    kind,
  });
  return { abandoned: true, site: updated, result };
}

async function checkSiteById(siteId, { autoAbandon = true } = {}) {
  const r = await pool.query('SELECT * FROM user_sites WHERE id = $1', [siteId]);
  const site = r.rows[0];
  if (!site) throw new Error('站点不存在');
  const result = await checkDomain(site.domain);
  await recordCheck(site.id, result);
  if (wantAutoAbandon(autoAbandon) && interceptKind(result)) {
    return abandonIfIntercepted(site, result);
  }
  const fresh = await pool.query('SELECT * FROM user_sites WHERE id = $1', [siteId]);
  return { abandoned: false, site: fresh.rows[0], result };
}

async function checkDomainOnly(domain, { autoAbandon = false } = {}) {
  const result = await checkDomain(domain);
  if (!wantAutoAbandon(autoAbandon) || !interceptKind(result)) {
    return { abandoned: false, result, sites: [] };
  }
  const apex = normalizeApex(domain);
  const rows = await pool.query(
    `SELECT * FROM user_sites
      WHERE lower(domain) = $1
        AND status <> 'deleted'`,
    [apex]
  );
  const abandoned = [];
  for (const site of rows.rows) {
    const out = await abandonIfIntercepted(site, result);
    if (out.abandoned) abandoned.push(out.site);
  }
  return { abandoned: abandoned.length > 0, result, sites: abandoned };
}

async function runOnce() {
  if (running) return { skipped: true };
  running = true;
  const summary = {
    checked: 0,
    blocked: 0,
    continue: 0,
    safe: 0,
    unknown: 0,
    abandoned: 0,
    errors: 0,
  };
  try {
    const { rows } = await pool.query(
      `SELECT id, domain, status FROM user_sites
        WHERE status <> 'deleted'
          AND status <> $1
          AND status <> $2
        ORDER BY
          CASE WHEN wechat_checked_at IS NULL THEN 0 ELSE 1 END,
          wechat_checked_at ASC NULLS FIRST,
          id ASC
        LIMIT 80`,
      [STATUS_WECHAT_BLOCKED, STATUS_WECHAT_CONTINUE]
    );
    for (const row of rows) {
      try {
        const out = await checkSiteById(row.id, { autoAbandon: AUTO_ABANDON_ENABLED });
        summary.checked += 1;
        const state = (out.result && out.result.state) || 'unknown';
        if (state === 'blocked') summary.blocked += 1;
        else if (state === 'continue') summary.continue += 1;
        else if (state === 'safe') summary.safe += 1;
        else summary.unknown += 1;
        if (out.abandoned) summary.abandoned += 1;
      } catch (e) {
        summary.errors += 1;
        console.error('[wechat-block] site check failed:', row.id, row.domain, e && e.message);
      }
      await sleep(PER_DOMAIN_DELAY_MS);
    }
  } catch (e) {
    console.error('[wechat-block] runOnce error:', e && e.message);
  } finally {
    running = false;
  }
  return summary;
}

function startWechatBlockCheck(intervalMs = CHECK_INTERVAL_MS) {
  if (timer) return;
  const tick = async () => {
    try {
      const summary = await runOnce();
      if (summary && !summary.skipped) {
        console.log(
          `[wechat-block] checked=${summary.checked} stop=${summary.blocked} ` +
            `continue=${summary.continue} abandoned=${summary.abandoned} ` +
            `safe=${summary.safe} unknown=${summary.unknown} errors=${summary.errors}`
        );
      }
    } catch (e) {
      console.error('[wechat-block] tick error:', e && e.message);
    }
  };
  setTimeout(tick, 20 * 1000).unref();
  timer = setInterval(tick, Math.max(60 * 1000, Number(intervalMs) || CHECK_INTERVAL_MS));
  if (timer.unref) timer.unref();
  console.log(
    `[wechat-block] background check started, interval=${Math.max(60 * 1000, Number(intervalMs) || CHECK_INTERVAL_MS)}ms`
  );
}

function enrichSiteRow(row) {
  if (!row) return row;
  const status = row.status;
  const labels = {
    pending: '待绑客服',
    ready: '待建站',
    creating: '建站中',
    active: '运行中',
    failed: '建站失败',
    offline: '已停用',
    deleted: '已删除',
    [STATUS_WECHAT_BLOCKED]: STATUS_LABEL_BLOCKED,
    [STATUS_WECHAT_CONTINUE]: STATUS_LABEL_CONTINUE,
  };
  const isStop = status === STATUS_WECHAT_BLOCKED;
  const isContinue = status === STATUS_WECHAT_CONTINUE;
  const checkState = String(row.wechat_check_state || '');
  const tagKind = checkState === 'blocked' || isStop ? 'stop' : checkState === 'continue' || isContinue ? 'continue' : null;
  const checkStatus = checkState ? statusText(checkState) : tagKind === 'stop' ? '停止访问' : tagKind === 'continue' ? '继续访问' : '';
  let statusLabel = labels[status] || status;
  if (tagKind === 'stop') statusLabel = '停止访问';
  else if (tagKind === 'continue') statusLabel = '继续访问';
  return {
    ...row,
    status_label: statusLabel,
    wechat_blocked: isStop,
    wechat_continue: isContinue,
    wechat_intercepted: isStop || isContinue,
    wechat_kind: isStop ? 'stop' : isContinue ? 'continue' : tagKind,
    wechat_check_status: checkStatus,
    wechat_check_copy: row.wechat_check_copy || '',
    wechat_tag: tagKind === 'stop' ? '停止访问' : tagKind === 'continue' ? '继续访问' : '',
    wechat_tag_kind: tagKind,
    wechat_deletable: !siteLib.isMainHost(row.domain),
    blocked_reason: isStop
      ? ERROR_WECHAT_BLOCKED
      : isContinue
        ? ERROR_WECHAT_CONTINUE
        : row.error || '',
  };
}

function bucketFromCheck(out) {
  const state = (out.result && out.result.state) || 'unknown';
  const status = out.site && out.site.status;
  if (state === 'blocked') return 'blocked';
  if (state === 'continue') return 'continue';
  if (state === 'safe') return 'safe';
  if (status === STATUS_WECHAT_BLOCKED) return 'blocked';
  if (status === STATUS_WECHAT_CONTINUE) return 'continue';
  return 'unknown';
}

async function checkSitesByUser(userId) {
  const { rows } = await pool.query(
    `SELECT id, domain, status FROM user_sites
      WHERE user_id = $1 AND status <> 'deleted'
      ORDER BY id DESC`,
    [userId]
  );
  const summary = {
    checked: 0,
    blocked: 0,
    continue: 0,
    safe: 0,
    unknown: 0,
    abandoned: 0,
    alreadyBlocked: 0,
    errors: 0,
  };
  const alerts = [];
  for (const row of rows) {
    try {
      const out = await checkSiteById(row.id, { autoAbandon: AUTO_ABANDON_ENABLED });
      const alert = buildSiteAlert(out.site || row, out.result);
      if (alert) alerts.push(alert);
      summary.checked += 1;
      const bucket = bucketFromCheck(out);
      if (bucket === 'blocked') {
        summary.blocked += 1;
        if (out.already) summary.alreadyBlocked += 1;
      } else if (bucket === 'continue') {
        summary.continue += 1;
        if (out.already) summary.alreadyBlocked += 1;
      } else if (bucket === 'safe') {
        summary.safe += 1;
      } else {
        summary.unknown += 1;
      }
      if (out.abandoned) summary.abandoned += 1;
    } catch (e) {
      summary.errors += 1;
      console.error('[wechat-block] team check failed:', row.id, row.domain, e && e.message);
    }
    await sleep(Math.min(PER_DOMAIN_DELAY_MS, 400));
  }
  const message =
    `检测完成：正常 ${summary.safe}，继续访问 ${summary.continue}，停止访问 ${summary.blocked}`;
  const items = (await siteLib.listByUser(userId)).map(enrichSiteRow);
  return { ...summary, stop: summary.blocked, message, items, alerts };
}

const STATUS_TEXT = {
  safe: '正常',
  continue: '继续访问',
  blocked: '停止访问',
  unknown: '检测失败',
};

function statusText(state) {
  return STATUS_TEXT[state] || STATUS_TEXT.unknown;
}

function publicItem(domain, result) {
  const state = (result && result.state) || 'unknown';
  return {
    domain: normalizeApex(domain) || String(domain || ''),
    status: statusText(state),
    state,
    copy: (result && result.copy) || '',
    detail: (result && result.detail) || '',
    provider: (result && result.provider) || '',
  };
}

function parseDomainList(text) {
  const raw = String(text || '').split(/[\s,;，；|]+/).filter(Boolean);
  const seen = new Set();
  const domains = [];
  for (const item of raw) {
    const d = normalizeApex(item);
    if (!d || !d.includes('.') || seen.has(d)) continue;
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(d)) continue;
    seen.add(d);
    domains.push(d);
  }
  return domains;
}

async function checkDomains(domains, { concurrency } = {}) {
  const list = [];
  const seen = new Set();
  for (const item of domains || []) {
    const d = normalizeApex(item);
    if (!d || seen.has(d)) continue;
    seen.add(d);
    list.push(d);
  }
  const limit = Math.max(1, Math.min(100, Number(concurrency) || 100));
  const results = new Array(list.length);
  let cursor = 0;
  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= list.length) return;
      const domain = list[idx];
      try {
        results[idx] = publicItem(domain, await checkDomain(domain));
      } catch (e) {
        results[idx] = publicItem(domain, {
          state: 'unknown',
          detail: String((e && e.message) || e),
        });
      }
    }
  }
  const n = Math.min(limit, list.length);
  if (n > 0) await Promise.all(Array.from({ length: n }, () => worker()));
  const summary = { total: results.length, safe: 0, continue: 0, blocked: 0, unknown: 0 };
  for (const r of results) {
    if (r.state === 'safe') summary.safe += 1;
    else if (r.state === 'continue') summary.continue += 1;
    else if (r.state === 'blocked') summary.blocked += 1;
    else summary.unknown += 1;
  }
  const message =
    `检测完成：正常 ${summary.safe}，继续访问 ${summary.continue}，停止访问 ${summary.blocked}` +
    (summary.unknown ? `，失败 ${summary.unknown}` : '');
  return { ...summary, stop: summary.blocked, message, items: results };
}

function buildSiteAlert(site, result) {
  const state = (result && result.state) || '';
  if (state !== 'continue' && state !== 'blocked') return null;
  return {
    id: site && site.id,
    domain: site && site.domain,
    status: statusText(state),
    state,
    copy: (result && result.copy) || '',
    deletable: !siteLib.isMainHost(site && site.domain),
  };
}

module.exports = {
  STATUS_WECHAT_BLOCKED,
  STATUS_WECHAT_CONTINUE,
  ERROR_WECHAT_BLOCKED,
  ERROR_WECHAT_CONTINUE,
  STATUS_LABEL: STATUS_LABEL_BLOCKED,
  STATUS_LABEL_BLOCKED,
  STATUS_LABEL_CONTINUE,
  normalizeApex,
  checkDomain,
  checkHost,
  checkUrlsec,
  checkSiteById,
  checkSitesByUser,
  checkDomainOnly,
  checkDomains,
  parseDomainList,
  publicItem,
  statusText,
  buildSiteAlert,
  runOnce,
  startWechatBlockCheck,
  enrichSiteRow,
};


