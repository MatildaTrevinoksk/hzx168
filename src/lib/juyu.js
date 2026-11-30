'use strict';

/**
 * 聚域（juyu.com）一口价域名查询。
 *
 * 走官方 AJAX 接口 POST /ykj/get_list，带服务端筛选 + 排序：
 *   ymhz=com     域名后缀
 *   dqsj=7       到期 ≥7 天
 *   wxjcx=1      微信未拦截
 *   pczcsx=1     国际注册商
 *   qiangjcx=1   没被墙
 *   jgpx=3       按域名价格排序（注意：不能同传 jgpx2=1，否则会翻成降序）
 *   page / psize 分页
 *
 * 该接口需要滑块验证，流程见 juyu-captcha：
 *   1. 注入本地 SDK
 *   2. /captcha/init → /captcha/verify 拿 token
 *   3. 先 POST /ykj/get_list body=token=... 解锁
 *   4. 再正常查询
 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const juyuCaptcha = require('./juyu-captcha');

const CHROME =
  process.env.PW_CHROMIUM ||
  '/opt/huazhixiao/.pw-browsers/chromium-1148/chrome-linux/chrome';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const AUTH_FILE = path.join(__dirname, 'juyu-auth.json');
const BASE = 'https://www.juyu.com';

/** 写死的筛选规则 */
const RULES = {
  suffix: '.COM',       // 服务端要带点大写
  minDaysLeft: 7,
  wechat: '1',
  registrar: '1',
  notBlocked: '1',
  sortByPrice: '3',
};

let _browser = null;

async function getBrowser() {
  if (_browser && _browser.isConnected()) return _browser;
  _browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-blink-features=AutomationControlled'],
  });
  return _browser;
}

async function closeBrowser() {
  if (_browser) {
    try { await _browser.close(); } catch (_) {}
    _browser = null;
  }
}

function loadAuth() {
  try {
    if (fs.existsSync(AUTH_FILE)) return JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
  } catch (_) {}
  return null;
}

async function newContext() {
  const browser = await getBrowser();
  const opts = {
    userAgent: UA,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1600, height: 1000 },
  };
  const auth = loadAuth();
  if (auth) opts.storageState = auth;
  const ctx = await browser.newContext(opts);
  await ctx.addInitScript(() => {
    try { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); } catch (_) {}
  });
  await juyuCaptcha.mountSdkRoute(ctx);
  return ctx;
}

/** 解析 get_list 返回的 html 片段 */
function parseRows(html) {
  const rows = [];
  const rowRe = /<tr[^>]*id="ymlist_(\d+)"[^>]*>([\s\S]*?)<\/tr>/g;
  let m;
  while ((m = rowRe.exec(html)) !== null) {
    const id = m[1];
    const body = m[2];
    const dm = body.match(/<a[^>]*class="a_ym"[^>]*>([^<]+)<\/a>/);
    const pm = body.match(/class="jg[^"]*"[^>]*data-jg="(\d+)"/);
    const em = body.match(/<span class="dqsj">([^<]+)<\/span>/);
    const sm = body.match(/<td class="sellid">[\s\S]*?<a[^>]*>([^<]+)<\/a>/);
    const im = body.match(/<div class="tdjj">([\s\S]*?)<\/div>/);
    const wm = body.match(/<td[^>]*>(\d+)<\/td>/);
    const clean = (s) => (s || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!dm) continue;
    rows.push({
      id,
      domain: dm[1].trim(),
      url: BASE + '/ykj/' + id + '/',
      price: pm ? Number(pm[1]) : 0,
      expireAt: em ? em[1].trim() : '',
      seller: sm ? sm[1].trim() : '',
      info: im ? clean(im[1]) : '',
      weight: wm ? wm[1] : '',
    });
  }
  return rows;
}

/** 计算剩余天数 */
function daysLeft(expireAt) {
  if (!expireAt) return null;
  const t = Date.parse(expireAt + 'T23:59:59');
  if (Number.isNaN(t)) return null;
  return Math.floor((t - Date.now()) / 86400000);
}

/**
 * 查询一口价列表（服务端已按规则筛好 + 价格升序）
 * @param {object} opts { page, psize, keyword }
 */
async function listOnePrice(opts = {}) {
  const pageNo = Math.max(1, Number(opts.page) || 1);
  const psize = Math.max(1, Math.min(50, Number(opts.psize) || 50));
  const ctx = await newContext();
  const page = await ctx.newPage();

  try {
    await page.goto(BASE + '/ykj/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await new Promise((r) => setTimeout(r, 2500));

    // 注入 SDK
    const sdkState = await juyuCaptcha.ensureSdk(page);
    if (sdkState === 'timeout' || sdkState === 'error') {
      throw new Error('验证码 SDK 加载失败：' + sdkState);
    }
    await new Promise((r) => setTimeout(r, 600));

    // 过滑块（最多重试 2 次）
    let cap = null;
    for (let i = 0; i < 3 && !(cap && cap.ok); i += 1) {
      cap = await juyuCaptcha.solve(page);
      if (!cap.ok) await new Promise((r) => setTimeout(r, 800));
    }
    if (!cap || !cap.ok) {
      throw new Error('滑块验证失败：' + JSON.stringify(cap && (cap.raw || cap.stage)));
    }

    const tokenStr = JSON.stringify({ code: cap.token, sessionId: cap.sessionId });

    // 解锁
    const unlock = await page.evaluate(async (tk) => {
      const res = await fetch('/ykj/get_list', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: 'token=' + encodeURIComponent(tk),
        credentials: 'include',
      });
      return await res.text();
    }, tokenStr);

    let unlockJson = null;
    try { unlockJson = JSON.parse(unlock); } catch (_) {}
    if (!unlockJson || unlockJson.code !== 1) {
      throw new Error('解锁失败：' + String(unlock).slice(0, 120));
    }

    // 正式查询
    const params = {
      ymhz: RULES.suffix,
      dqsj_1: String(RULES.minDaysLeft),   // 到期 ≥N 天用 dqsj_1，不是 dqsj
      wxjcx: RULES.wechat,
      pczcsx: RULES.registrar,
      qiangjcx: RULES.notBlocked,
      jgpx: RULES.sortByPrice,
      page: String(pageNo),
      psize: String(psize),
    };
    if (opts.keyword) params.gjz_cha = String(opts.keyword).slice(0, 40);

    const raw = await page.evaluate(async (p) => {
      const res = await fetch('/ykj/get_list', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: new URLSearchParams(p).toString(),
        credentials: 'include',
      });
      return await res.text();
    }, params);

    let j = null;
    try { j = JSON.parse(raw); } catch (_) {}
    if (!j || j.code !== 1) {
      const msg = (j && j.msg) || String(raw).slice(0, 120);
      throw new Error('查询失败：' + msg);
    }

    const rows = parseRows(j.html || '');
    for (const r of rows) r.daysLeft = daysLeft(r.expireAt);

    return {
      items: rows,
      total: j.count || 0,
      page: pageNo,
      psize,
      jgpx: j.jgpx,
      rules: RULES,
    };
  } finally {
    await ctx.close().catch(() => {});
  }
}

/** 兼容旧接口：按写死规则查询并返回前 N 条 */
async function listFiltered(opts = {}) {
  const limit = Math.max(1, Math.min(50, Number(opts.limit) || 50));
  const r = await listOnePrice({ page: opts.page || 1, psize: limit, keyword: opts.keyword });
  return {
    items: r.items.slice(0, limit),
    total: r.total,
    realTotal: r.total,
    page: r.page,
    rules: RULES,
  };
}

/**
 * 查账户余额（超管用）
 * 页面：/user/ 顶部「總金額 ￥x 凍結 ￥x 可用 ￥x 待結算 ￥x 積分 x」
 */
async function getBalance() {
  const ctx = await newContext();
  const page = await ctx.newPage();
  try {
    await page.goto(BASE + '/user/', { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});

    // header 异步渲染，轮询等「總金額」出现
    let text = '';
    for (let i = 0; i < 40; i += 1) {
      text = await page.evaluate(() => {
        const pick = ['.user-main', '#app', 'main', '.main'];
        for (const sel of pick) {
          const el = document.querySelector(sel);
          if (el && el.innerText && /總金額|总金额/.test(el.innerText)) return el.innerText;
        }
        return document.body.innerText || '';
      });
      if (/總金額|总金额/.test(text)) break;
      await new Promise((r) => setTimeout(r, 1000));
    }

    const num = (re) => {
      const m = text.match(re);
      if (!m) return null;
      return Number(String(m[1]).replace(/,/g, ''));
    };

    const balance = {
      total: num(/總金額\s*￥?\s*([\d.,]+)/) ?? num(/总金额\s*￥?\s*([\d.,]+)/),
      frozen: num(/凍結\s*￥?\s*([\d.,]+)/) ?? num(/冻结\s*￥?\s*([\d.,]+)/),
      available: num(/可用\s*￥?\s*([\d.,]+)/),
      pending: num(/待結算\s*￥?\s*([\d.,]+)/) ?? num(/待结算\s*￥?\s*([\d.,]+)/),
      points: num(/積分[:：]?\s*([\d.,]+)/) ?? num(/积分[:：]?\s*([\d.,]+)/),
      currency: 'CNY',
      uid: (text.match(/ID[:：]\s*(\d+)/) || [])[1] || '',
      raw: text.slice(0, 300),
      fetchedAt: new Date().toISOString(),
    };
    return balance;
  } finally {
    await ctx.close().catch(() => {});
  }
}

/** 充值入口（页面内操作，系统只给入口） */
const RECHARGE = {
  userCenter: 'https://www.juyu.com/user/',
  hint: '登录聚域 → 财务管理 → 在线充值，选 USDT 后按页面提示转账',
  telegram: '@JuyuTina',
  service: 'service@juyu.com',
};

module.exports = {
  listOnePrice,
  getBalance,
  RECHARGE,
  listFiltered,
  parseRows,
  daysLeft,
  RULES,
  closeBrowser,
  getBrowser,
};
