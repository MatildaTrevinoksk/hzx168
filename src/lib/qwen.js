'use strict';

/**
 * 千问（qianwen.com）真实扫码登录
 *
 * 走官方 passport 扫码链路：
 *   POST https://api.qianwen.com/api/account/login/v2/qrcode/generate  -> {content, requestId}
 *   POST https://api.qianwen.com/api/account/login/v2/qrcode/status    -> {status}
 *   status: INIT | SCANNED | CONFIRMED | FAIL | EXPIRED | CANCELED
 *
 * 每个 ticket 一个独立 BrowserContext，扫码确认后导出 storageState 作为托管凭证。
 * context 数量有硬上限，超出时淘汰最旧的；生成二维码带重试，避免偶发网络抖动直���失败。
 */

const { chromium } = require('playwright');

const CHROME =
  process.env.PW_CHROMIUM ||
  '/opt/huazhixiao/.pw-browsers/chromium-1148/chrome-linux/chrome';

const HOME = 'https://www.qianwen.com/';
const API_GEN = 'https://api.qianwen.com/api/account/login/v2/qrcode/generate';
const API_STATUS = 'https://api.qianwen.com/api/account/login/v2/qrcode/status';

const QR_REFRESH_MS = Number(process.env.QWEN_QR_REFRESH_MS || 40000);
const MAX_LIVE = Number(process.env.QWEN_MAX_SESSIONS || 3);
// 千问 App 扫码后打开的确认页（官方二维码实际编码的地址，不是 generate 返回的 content）
const QR_PAGE =
  process.env.QWEN_QR_PAGE || 'https://m.qianwen.com/app/tongyi/tongyi-hybrid/qr-login';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let browserPromise = null;
/** ticket -> { ctx, page, requestId, qrContent, bornAt, status, openedAt } */
const live = new Map();

function log(...args) {
  console.log('[qwen]', ...args);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getBrowser() {
  if (browserPromise) {
    try {
      const b = await browserPromise;
      if (b.isConnected()) return b;
    } catch (_) {
      /* rebuild below */
    }
    browserPromise = null;
  }
  browserPromise = chromium
    .launch({
      executablePath: CHROME,
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--lang=zh-CN',
        '--disable-blink-features=AutomationControlled',
        '--disable-extensions',
        '--mute-audio',
      ],
    })
    .then((b) => {
      b.on('disconnected', () => {
        log('browser disconnected');
        browserPromise = null;
        live.clear();
      });
      log('browser launched');
      return b;
    })
    .catch((err) => {
      browserPromise = null;
      throw err;
    });
  return browserPromise;
}

async function fetchJson(page, api, payload, tries = 3) {
  let lastErr = null;
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await page.evaluate(
        async (arg) => {
          const r = await fetch(arg.api, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: arg.body,
          });
          const text = await r.text();
          try {
            return { ok: true, json: JSON.parse(text) };
          } catch (_) {
            return { ok: false, error: 'bad json: ' + text.slice(0, 120) };
          }
        },
        { api, body: JSON.stringify(payload || {}) }
      );
      if (res && res.ok) return res.json;
      lastErr = new Error((res && res.error) || 'empty response');
    } catch (err) {
      lastErr = err;
    }
    if (i < tries - 1) await sleep(700 + i * 500);
  }
  throw lastErr || new Error('request failed');
}

async function generateQr(page) {
  const res = await fetchJson(page, API_GEN, {});
  const data = (res && res.data) || {};
  if (!data.requestId || !data.content) {
    throw new Error('qrcode generate failed: ' + JSON.stringify(res).slice(0, 160));
  }
  return {
    requestId: data.requestId,
    qrContent: `${QR_PAGE}?id=${encodeURIComponent(data.requestId)}&pha=true`,
  };
}

async function queryStatus(page, requestId) {
  try {
    const res = await fetchJson(page, API_STATUS, { requestId }, 2);
    return (res && res.data && res.data.status) || 'UNKNOWN';
  } catch (_) {
    return 'UNKNOWN';
  }
}

function evictOldest(exceptTicket) {
  let oldest = null;
  for (const [ticket, entry] of live) {
    if (ticket === exceptTicket) continue;
    if (!oldest || entry.openedAt < oldest.entry.openedAt) oldest = { ticket, entry };
  }
  if (!oldest) return false;
  log('evict', oldest.ticket);
  live.delete(oldest.ticket);
  oldest.entry.ctx.close().catch(() => {});
  return true;
}

async function openSession(ticket) {
  // 已有同名会话先回收
  const prev = live.get(ticket);
  if (prev) {
    live.delete(ticket);
    await prev.ctx.close().catch(() => {});
  }
  while (live.size >= MAX_LIVE) {
    if (!evictOldest(ticket)) break;
  }

  const browser = await getBrowser();
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    userAgent: UA,
  });
  const page = await ctx.newPage();

  // 砍掉图片/字体/媒体，页面轻很多，多开也不至于抢带宽
  await page.route('**/*', (route) => {
    const type = route.request().resourceType();
    if (type === 'image' || type === 'media' || type === 'font') return route.abort();
    return route.continue();
  });
  page.on('crash', () => log('page crashed', ticket));

  try {
    await page.goto(HOME, { waitUntil: 'domcontentloaded', timeout: 30000 });
    // 页面 bootstrap 的轮询请求永远不会 idle，别等 networkidle，固定短等
    await sleep(1500);
    const qr = await generateQr(page);
    const entry = {
      ctx,
      page,
      requestId: qr.requestId,
      qrContent: qr.qrContent,
      bornAt: Date.now(),
      openedAt: Date.now(),
      status: 'INIT',
    };
    live.set(ticket, entry);
    log('session open', ticket, qr.requestId, 'live=' + live.size);
    return entry;
  } catch (err) {
    await ctx.close().catch(() => {});
    throw err;
  }
}

async function rotateIfStale(ticket) {
  const entry = live.get(ticket);
  if (!entry) return null;
  // 并发保护：心跳和前端轮询会同时进来，不加锁会连环换码，把用户正在扫的码换掉
  if (entry.refreshing) return entry;
  // 已经扫码等确认了，不要再换码
  if (entry.status === 'SCANNED') return entry;
  if (Date.now() - entry.bornAt < QR_REFRESH_MS) return entry;
  entry.refreshing = true;
  try {
    const qr = await generateQr(entry.page);
    entry.requestId = qr.requestId;
    entry.qrContent = qr.qrContent;
    entry.bornAt = Date.now();
    entry.status = 'INIT';
    log('qr rotated', ticket, qr.requestId);
  } catch (err) {
    log('rotate failed', ticket, err.message);
  } finally {
    entry.refreshing = false;
  }
  return entry;
}

async function sync(ticket) {
  const entry = live.get(ticket);
  if (!entry) return null;
  if (entry.page.isClosed()) {
    live.delete(ticket);
    return null;
  }
  // 同一会话串行，并发时直接返回缓存状态
  if (entry.syncing) return { status: entry.status, qrContent: entry.qrContent };
  entry.syncing = true;
  try {
    const rotated = await rotateIfStale(ticket);
    if (!rotated) return null;
    const st = await queryStatus(rotated.page, rotated.requestId);
    rotated.status = st;
    return { status: st, qrContent: rotated.qrContent };
  } finally {
    entry.syncing = false;
  }
}

async function collect(ticket) {
  const entry = live.get(ticket);
  if (!entry) return null;
  const { ctx, page } = entry;

  await sleep(1200);
  await page.goto(HOME, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
  await sleep(3500);

  let account = { name: '', id: '', nickname: '' };
  try {
    account = await page.evaluate(async () => {
      const out = { name: '', id: '', nickname: '' };
      try {
        const r = await fetch('https://api.qianwen.com/api/v2/user/info', { credentials: 'include' });
        const j = await r.json();
        const d = (j && (j.data || j.result)) || {};
        out.id = String(d.userId || d.uid || d.id || d.user_id || '');
        out.nickname = String(d.nickname || d.nickName || '');
        out.name = String(d.nickname || d.nickName || d.userName || d.mobile || d.loginId || '');
      } catch (_) {}
      return out;
    });
  } catch (_) {}

  const state = await ctx.storageState();
  const cookies = state.cookies || [];
  const loginCookie = cookies.find(
    (c) => /LOGIN|SESSION|_tb_token_|cookie2|b-user-id|user/i.test(c.name) && c.value
  );

  if (!account.id && loginCookie) account.id = loginCookie.value.slice(0, 64);
  if (!account.name) {
    account.name = account.nickname || (account.id ? '千问_' + String(account.id).slice(-8) : '');
  }

  return { account, credentials: state, cookieCount: cookies.length };
}

/** 服务启动时预热浏览器，避免第一次扫码等冷启动 */
async function warmup() {
  try {
    const b = await getBrowser();
    const ctx = await b.newContext({
      viewport: { width: 1280, height: 900 },
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
      userAgent: UA,
    });
    const page = await ctx.newPage();
    await page.route('**/*', (route) => {
      const type = route.request().resourceType();
      if (type === 'image' || type === 'media' || type === 'font') return route.abort();
      return route.continue();
    });
    await page.goto(HOME, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(1200);
    await ctx.close();
    log('warmup done');
  } catch (err) {
    log('warmup failed:', err.message);
  }
}

async function close(ticket) {
  const entry = live.get(ticket);
  if (!entry) return;
  live.delete(ticket);
  await entry.ctx.close().catch(() => {});
  log('session closed', ticket, 'live=' + live.size);
}

async function closeAll() {
  const tickets = [...live.keys()];
  for (const t of tickets) await close(t);
}

function has(ticket) {
  const e = live.get(ticket);
  return Boolean(e && !e.page.isClosed());
}

function stats() {
  return { live: live.size, browser: Boolean(browserPromise) };
}

function tickets() {
  return [...live.keys()];
}

module.exports = {
  openSession,
  sync,
  collect,
  close,
  closeAll,
  has,
  stats,
  tickets,
  warmup,
  QR_REFRESH_MS,
};
