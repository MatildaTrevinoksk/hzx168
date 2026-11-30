'use strict';

/**
 * 聚域网（juyu.com）一口价域名查询。
 *
 * 该站有阿里云 WAF 的 JS 挑战（acw_sc__v2），curl 拿不到内容，
 * 必须用真实浏览器执行 JS。这里复用同一个 Chromium 实例。
 *
 * 列表页：https://www.juyu.com/ykj/
 * 行结构：tr[id="ymlist_<id>"]
 *   a.a_ym 域名 / .jg[data-jg] 价格 / .tdjj 建站收录 / .sellid 卖家 / .dqsj 到期
 */

const { chromium } = require('playwright');

const CHROME =
  process.env.PW_CHROMIUM ||
  '/opt/huazhixiao/.pw-browsers/chromium-1148/chrome-linux/chrome';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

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

/**
 * 抓一口价列表
 * @param {object} opts
 * @param {number} [opts.page=1]
 * @param {string} [opts.keyword]  关键词（域名片段）
 * @param {string} [opts.storageState] 登录态 JSON（可选，登录后能看更多）
 * @returns {Promise<{items: Array, total: number|null, page: number}>}
 */
async function listOnePrice(opts = {}) {
  const pageNo = Math.max(1, Number(opts.page) || 1);
  const keyword = String(opts.keyword || '').trim();

  const browser = await getBrowser();
  const ctxOpts = {
    userAgent: UA,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 },
  };
  if (opts.storageState) {
    try { ctxOpts.storageState = JSON.parse(opts.storageState); } catch (_) {}
  }
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();

  try {
    const params = new URLSearchParams();
    if (keyword) params.set('ym', keyword);
    if (pageNo > 1) params.set('page', String(pageNo));
    const qs = params.toString();
    const url = 'https://www.juyu.com/ykj/' + (qs ? `?${qs}` : '');

    // 带重试的导航（juyu 有频率限制，偶发超时）
    let lastErr = null;
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt += 1) {
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        ok = true;
      } catch (e) {
        lastErr = e;
        if (attempt < 2) await page.waitForTimeout(3000 * (attempt + 1));
      }
    }
    if (!ok) throw lastErr || new Error('页面加载失败');
    await page.waitForSelector('tr[id^="ymlist_"]', { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(1500);

    const data = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('tr[id^="ymlist_"]')];
      const items = rows.map((tr) => {
        const idRaw = tr.id || '';
        const a = tr.querySelector('a.a_ym');
        const priceEl = tr.querySelector('.jg');
        const tds = tr.querySelectorAll('td');
        const text = (el) => (el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : '');
        return {
          id: idRaw.replace('ymlist_', ''),
          domain: text(a),
          url: a ? 'https://www.juyu.com' + a.getAttribute('href') : '',
          weight: text(tds[1]),
          info: text(tr.querySelector('.tdjj')),
          seller: text(tr.querySelector('.sellid')),
          expireAt: text(tr.querySelector('.dqsj')),
          price: priceEl ? Number(priceEl.getAttribute('data-jg')) || 0 : 0,
        };
      });
      const bodyText = (document.body.innerText || '').replace(/\s+/g, ' ');
      const m = bodyText.match(/共\s*([\d,]+)\s*[条條]/);
      return { items, total: m ? Number(m[1].replace(/,/g, '')) : null };
    });

    return { items: data.items, total: data.total, page: pageNo, keyword };
  } finally {
    await ctx.close().catch(() => {});
  }
}

/**
 * 写死的筛选规则：
 *   1. 域名长度：不限制
 *   2. 只要 .com
 *   3. 到期 >= 7 天
 *   4. 微信未拦截 / 国际注册商 / 未被墙 —— 需要外部检测，见 checkExtras
 */
const RULES = {
  suffix: '.com',
  minDaysLeft: 7,
};

function passBaseRules(item, now = Date.now()) {
  const d = String(item.domain || '').toLowerCase();
  if (!d.endsWith(RULES.suffix)) return false;
  if (!item.expireAt) return false;
  const t = Date.parse(item.expireAt + 'T23:59:59');
  if (!t || Number.isNaN(t)) return false;
  const daysLeft = Math.floor((t - now) / 86400000);
  if (daysLeft < RULES.minDaysLeft) return false;
  item.daysLeft = daysLeft;
  return true;
}

/**
 * 抓列表并按规则过滤，自动翻页凑够 limit 条
 * @param {object} opts { page, limit, keyword, storageState }
 */
async function listFiltered(opts = {}) {
  const dc = require('./domain-check');
  const want = Math.max(1, Math.min(100, Number(opts.limit) || 50));
  const pageNo = Math.max(1, Number(opts.page) || 1);
  const needRegistrar = opts.checkRegistrar !== false;

  const r = await listOnePrice({ page: pageNo, keyword: opts.keyword, storageState: opts.storageState });
  const batch = r.items.filter((it) => passBaseRules(it));

  if (needRegistrar && batch.length) {
    const regs = await dc.checkRegistrarMany(batch.map((x) => x.domain), 15);
    for (const it of batch) {
      it.registrar = regs.get(it.domain) || { ok: null, registrar: '', reason: '未知' };
    }
  }

  return {
    items: batch.slice(0, want),
    total: Math.min(r.total || 0, 200),   // 前端最多翻到 200
    realTotal: r.total || 0,
    page: pageNo,
    rules: RULES,
  };
}

module.exports = { listOnePrice, listFiltered, passBaseRules, RULES, closeBrowser, getBrowser };
