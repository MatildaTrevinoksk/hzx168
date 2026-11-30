'use strict';

/**
 * 聚域验证码绕过。
 *
 * 原理：
 *   聚域的滑块 SDK 是自研 UMD 包，从 tlyzoss.beiyongzhan.com 加载。
 *   服务器访问不了那个 CDN，所以本地存了一份，用 Playwright route 注入。
 *
 *   验证流程：
 *     1. POST /captcha/init      → { captchaId, encryptionPublicKey }
 *     2. 构造人类轨迹 trail + offset(=maxOffset) + duration
 *     3. CaptchaSDKCore.buildEncryptedVerifyRequest 加密
 *     4. POST /captcha/verify    → { token, session_id, verified: true }
 *
 *   拿到 token 后：
 *     - 登录：dlzh_tlyz = JSON.stringify({code: token, sessionId})
 *     - 查询：先 POST /ykj/get_list body=token=... 解锁，之后正常查询
 */

const fs = require('fs');
const path = require('path');

const SDK_DIR = path.join(__dirname, 'sdk');
const SDK_FILE = 'captcha-sdk.legacy-full.umd-1.0.0.js';
const SDK_URL =
  'https://tlyzoss.beiyongzhan.com/sdk/captcha/releases/1.0.0/' + SDK_FILE;

const MAX_OFFSET = 286;   // 滑块轨道 330 - 滑块 44

/** 给 Playwright context 挂 route，把 SDK 请求换成本地文件 */
async function mountSdkRoute(ctx) {
  await ctx.route('https://tlyzoss.beiyongzhan.com/**', async (route) => {
    const name = route.request().url().split('/').pop().split('?')[0];
    const local = path.join(SDK_DIR, name);
    if (fs.existsSync(local)) {
      return route.fulfill({
        status: 200,
        contentType: 'application/javascript; charset=utf-8',
        body: fs.readFileSync(local),
      });
    }
    return route.continue().catch(() => route.abort());
  });
}

/** 在页面里注入 SDK script 标签，等它可用 */
async function ensureSdk(page) {
  const state = await page.evaluate(() => new Promise((resolve) => {
    if (window.CaptchaSDKCore) return resolve('already');
    const s = document.createElement('script');
    s.src = 'https://tlyzoss.beiyongzhan.com/sdk/captcha/releases/1.0.0/' +
      'captcha-sdk.legacy-full.umd-1.0.0.js';
    s.onload = () => resolve('loaded');
    s.onerror = () => resolve('error');
    document.head.appendChild(s);
    setTimeout(() => resolve('timeout'), 15000);
  }));
  return state;
}

/** 生成一条人类化拖动轨迹 */
function buildTrail(maxOffset, duration, steps = 35) {
  const trail = [];
  for (let i = 0; i <= steps; i += 1) {
    const p = i / steps;
    // ease-out：起步快、末端慢，接近真人手感
    const eased = 1 - Math.pow(1 - p, 2.1);
    trail.push({
      x: Math.round(maxOffset * eased * 100) / 100,
      y: Math.round((Math.random() - 0.5) * 2 * 100) / 100,
      time: Math.round((duration * i) / steps),
    });
  }
  return trail;
}

/**
 * 走一遍验证码，返回 { token, sessionId }
 * 页面必须已经注入 SDK（先调 ensureSdk）
 */
async function solve(page) {
  return await page.evaluate(async (maxOffset) => {
    const init = await (await fetch('/captcha/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ request_id: 'fp_' + Date.now(), scene: 'default' }),
      credentials: 'include',
    })).json();

    if (init.code !== 1 || !init.data) {
      return { ok: false, stage: 'init', raw: init };
    }

    const d = init.data;
    const duration = 820 + Math.floor(Math.random() * 420);
    const steps = 35;
    const trail = [];
    for (let i = 0; i <= steps; i += 1) {
      const p = i / steps;
      const eased = 1 - Math.pow(1 - p, 2.1);
      trail.push({
        x: Math.round(maxOffset * eased * 100) / 100,
        y: Math.round((Math.random() - 0.5) * 2 * 100) / 100,
        time: Math.round((duration * i) / steps),
      });
    }

    const core = window.CaptchaSDKCore;
    if (!core || typeof core.buildEncryptedVerifyRequest !== 'function') {
      return { ok: false, stage: 'core' };
    }

    const payload = await core.buildEncryptedVerifyRequest(
      {
        offset: maxOffset,
        duration,
        trail,
        fingerprint: 'fp_' + Date.now(),
        captchaId: d.captchaId,
        serverPublicKey: d.encryptionPublicKey,
      },
      core.createCryptoManager()
    );

    const v = await (await fetch('/captcha/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      credentials: 'include',
    })).json();

    if (v.code === 1 && v.data && v.data.verified) {
      return {
        ok: true,
        token: v.data.token,
        sessionId: v.data.session_id,
        risk: v.data.risk_level,
      };
    }
    return { ok: false, stage: 'verify', raw: v };
  }, MAX_OFFSET);
}

module.exports = {
  SDK_DIR,
  SDK_URL,
  MAX_OFFSET,
  mountSdkRoute,
  ensureSdk,
  buildTrail,
  solve,
};
