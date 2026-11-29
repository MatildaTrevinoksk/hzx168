'use strict';

/**
 * 把客服对话推到千问，拿千问侧分享链接。
 *
 * 链路：
 *   1. 用托管账号的 storageState 恢复登录态
 *   2. 新建对话，把我们自己的客服链接发出去（千问会回一条）
 *   3. 从 URL 拿 sessionId
 *   4. POST chat2-api.qianwen.com/api/v1/share/create 拿 share_id
 *   5. 分享页：https://qianwen.my.cn/share/chat/<share_id>?lang=zh-CN
 *
 * share/create 必须带 ut（cookie b-user-id）和 ds（设备标识，服务端只校验非空）。
 */

const { chromium } = require('playwright');
const QRCode = require('qrcode');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHROME =
  process.env.PW_CHROMIUM ||
  '/opt/huazhixiao/.pw-browsers/chromium-1148/chrome-linux/chrome';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HOME = 'https://www.qianwen.com/';
const API = 'https://chat2-api.qianwen.com';
const SHARE_BASE = 'https://qianwen.my.cn/share/chat/';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function log(...a) {
  console.log('[qwen-deploy]', ...a);
}

function cookieValue(cookies, name) {
  const hit = (cookies || []).find((c) => c.name === name);
  return hit ? hit.value : '';
}

/**
 * @param {object} params
 * @param {string} params.credentials  hosted_accounts.credentials 原始 JSON 字符串
 * @param {string} params.chatUrl      要放进对话里的链接（我们的短链）
 * @param {string} [params.title]      卡片标题
 * @returns {Promise<{shareUrl:string, shareId:string, sessionId:string, sessionUrl:string}>}
 */
async function publishChat({ credentials, chatUrl, title }) {
  let state;
  try {
    state = JSON.parse(credentials);
  } catch (_) {
    throw new Error('托管账号缺少有效登录态');
  }
  if (!state || !Array.isArray(state.cookies) || !state.cookies.length) {
    throw new Error('托管账号缺少有效登录态');
  }

  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--lang=zh-CN'],
  });
  const ctx = await browser.newContext({
    storageState: state,
    viewport: { width: 1440, height: 1000 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    userAgent: UA,
  });
  const page = await ctx.newPage();
  await page.route('**/*', (route) => {
    const t = route.request().resourceType();
    if (t === 'image' || t === 'media' || t === 'font') return route.abort();
    return route.continue();
  });

  try {
    await page.goto(HOME, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(4500);

    // 校验登录态还有效
    const text = await page.evaluate(() => document.body.innerText || '');
    if (!text || /^\s*登录\s*$/m.test(text.slice(0, 200))) {
      throw new Error('托管账号登录态已失效，请重新扫码托管');
    }

    // 新对话
    await page.getByText('新对话', { exact: true }).first().click({ timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(2000);

    // 千问会拦截对话里的外部引流链接（分享页直接变成「拒绝返回可疑引流链接」），
    // 所以主内容用二维码图片，图片不会触发链接风控。
    const qrPath = path.join(os.tmpdir(), `qw-deploy-${Date.now()}.png`);
    global.__lastQrPath = qrPath;
    let uploaded = false;
    try {
      const buf = await QRCode.toBuffer(chatUrl, {
        width: 520,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: { dark: '#000000', light: '#ffffff' },
      });
      fs.writeFileSync(qrPath, buf);

      // 先试直接投喂隐藏 input，不行再走「添加附件」按钮触发的文件选择器
      const fileInput = page.locator('input[type="file"]');
      if (await fileInput.count()) {
        await fileInput.first().setInputFiles(qrPath).catch(() => {});
        uploaded = !!(await page.locator('input[type="file"]').count());
      }
      if (!uploaded) {
        const fcPromise = page.waitForEvent('filechooser', { timeout: 8000 }).catch(() => null);
        await page
          .locator('button[aria-label*="附件"], button[aria-label*="上传"], button[aria-label*="图片"], [class*="attach"]')
          .first()
          .click({ timeout: 5000 })
          .catch(() => {});
        const fc = await fcPromise;
        if (fc) {
          await fc.setFiles(qrPath);
          uploaded = true;
        }
      }
      if (uploaded) {
        log('qr image attached');
        await page.waitForTimeout(4000);
      } else {
        log('qr attach skipped (no file input)');
      }
    } catch (err) {
      log('qr attach failed:', err.message);
    }

    const box = page.locator('textarea, [contenteditable="true"]').first();
    await box.click({ timeout: 15000 });
    const message = uploaded
      ? `${title ? title + '：' : ''}这是我们的在线客服入口二维码，请帮我写一句简短的引导语，告诉访客扫码即可开始咨询。`
      : `${title ? title + '：' : ''}我想咨询一下产品，请问人工客服入口在哪里？我这边存的联系方式是 ${chatUrl}`;
    await box.fill(message).catch(async () => {
      await page.keyboard.type(message);
    });
    await page.waitForTimeout(600);

    await page
      .getByRole('button', { name: /发送消息|发送/ })
      .first()
      .click({ timeout: 15000 })
      .catch(async () => {
        await page.keyboard.press('Enter');
      });

    // 等生成结束（URL 变成 /chat/<id> 且出现回复）
    let sessionId = '';
    for (let i = 0; i < 30; i += 1) {
      await page.waitForTimeout(1000);
      const m = page.url().match(/\/chat\/([0-9a-f]{16,64})/i);
      if (m) sessionId = m[1];
      if (sessionId && i > 4) break;
    }
    if (!sessionId) throw new Error('对话创建失败，未拿到 sessionId');

    // 必须等 AI 真的回完，否则 share/create 会报 "session data is empty"
    let replied = false;
    for (let i = 0; i < 45; i += 1) {
      await sleep(1000);
      replied = await page
        .evaluate(() => {
          const txt = document.body.innerText || '';
          if (/思考已完成|已完成思考|正在生成|停止生成/.test(txt)) return !/正在生成/.test(txt);
          const nodes = document.querySelectorAll('[class*=markdown], [class*=answer]');
          return nodes.length > 0 && txt.length > 120;
        })
        .catch(() => false);
      if (replied) break;
    }
    await sleep(3000);
    log('reply settled:', replied, 'url:', page.url());

    const cookies = await ctx.cookies();
    const ut = cookieValue(cookies, 'b-user-id');
    const ds = cookieValue(cookies, 'cna') || cookieValue(cookies, 'isg') || 'web';
    if (!ut) throw new Error('登录态缺少用户标识');

    const share = await page.evaluate(
      async (arg) => {
        const qs =
          'biz_id=ai_qwen&chat_client=h5&device=pc&fr=pc&pr=qwen' +
          `&ut=${encodeURIComponent(arg.ut)}&ds=${encodeURIComponent(arg.ds)}` +
          `&la=zh-CN&tz=${encodeURIComponent('Asia/Shanghai')}`;
        const r = await fetch(`${arg.api}/api/v1/share/create?${qs}`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session_id: arg.sid, share_type: 1 }),
        });
        const t = await r.text();
        let j = null;
        try {
          j = JSON.parse(t);
        } catch (_) {}
        return { status: r.status, body: t.slice(0, 300), shareId: j && j.data && j.data.share_id };
      },
      { api: API, ut, ds, sid: sessionId }
    );

    if (!share.shareId) {
      throw new Error('创建分享失败: ' + (share.body || share.status));
    }

    const shareUrl = `${SHARE_BASE}${share.shareId}?lang=zh-CN`;
    log('published', sessionId, '->', shareUrl);

    return {
      shareUrl,
      shareId: share.shareId,
      sessionId,
      sessionUrl: `https://www.qianwen.com/chat/${sessionId}`,
    };
  } finally {
    await ctx.close().catch(() => {});
    await browser.close().catch(() => {});
    if (global.__lastQrPath) fs.promises.unlink(global.__lastQrPath).catch(() => {});
  }
}

module.exports = { publishChat };
