'use strict';

/**
 * 用千问 Go 生成一个「引用客服 SDK」的应用，拿回 CDN 直链。
 *
 * 产物形态：一个只有 <div id="app"></div> + <script src="https://hzx188.cc/kefu-v2.js"> 的壳页面，
 * 发布在 workspace-cdn.uzone.com 上，Content-Type 是 text/html，打开即渲染。
 */

const { chromium } = require('playwright');

const CHROME =
  process.env.PW_CHROMIUM ||
  '/opt/huazhixiao/.pw-browsers/chromium-1148/chrome-linux/chrome';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[qwen-app]', ...a);

function buildTask(slug) {
  return `做一个在线咨询页面，使用我们现成的客服 JS SDK。

我们已经有封装好的客服组件脚本 https://hzx188.cc/kefu-v2.js ，它会在页面加载后自动渲染完整的客服界面（顶部会话标题栏、消息列表、输入框、发送按钮、图片与文件上传按钮、气泡头像、消息轮询），是一个开箱即用的 web 组件。

页面只需要：
1. <head> 里设置 charset、viewport，title 为「在线咨询」
2. 在 <head> 或 body 开头加一段内联脚本：<script>window.__KEFU_SLUG__ = ${JSON.stringify(slug)};</script>
3. <body> 里保留一个空的挂载点 <div id="app"></div>
4. 在 body 末尾引入 <script src="https://hzx188.cc/kefu-v2.js"></script>
5. html/body 高度 100%，margin 0，overflow hidden，适配手机安全区

不需要写任何聊天逻辑，SDK 会自己接管。

做好后发布成可访问的应用，把地址给我。`;
}

async function parseCards(page) {
  return page.evaluate(async () => {
    const ut = (document.cookie.match(/b-user-id=([^;]+)/) || [])[1] || '';
    const QS =
      `biz_id=ai_qwen&chat_client=h5&device=pc&fr=pc&pr=qwen&ut=${encodeURIComponent(ut)}` +
      `&la=zh-CN&tz=${encodeURIComponent('Asia/Shanghai')}&wv=4.16.7&tq=SB&ve=4.16.7`;
    const out = { cards: [], tasks: [] };
    const lr = await fetch(`https://qwen-agent-api.qianwen.com/api/v1/agent/task/normal/list?${QS}`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pageSize: 10 }),
    });
    const lj = await lr.json();
    const list = (lj.data && lj.data.list) || [];
    out.tasks = list.map((t) => ({
      id: t.taskId,
      name: t.taskName,
      status: t.taskStatus,
      ut: t.updatedTime,
    }));
    for (const t of list.slice(0, 5)) {
      try {
        const mr = await fetch(
          `https://chat2-api.qianwen.com/api/v1/session/msg/list?${QS}&session_id=${encodeURIComponent(t.taskId)}&page_size=30&event_filter=all&return_response_messages=true&forward=false&include_pos=false`,
          { credentials: 'include' }
        );
        const mj = await mr.json();
        for (const conv of (mj.data && mj.data.list) || []) {
          for (const m of conv.response_messages || []) {
            const md = m.meta_data || {};
            for (const ml of md.multi_load || []) {
              if (ml.type === 'claw_pa_app_card') {
                out.cards.push({
                  taskId: t.taskId,
                  title: ml.content.title,
                  preview_url: ml.content.preview_url,
                  artifact_id: ml.content.artifact_id,
                });
              }
            }
          }
        }
      } catch (e) { /* ignore */ }
    }
    return out;
  });
}

/**
 * @param {string} credentials hosted_accounts.credentials
 * @param {{slug:string}} opts
 * @returns {Promise<{previewUrl:string, artifactId:string, taskId:string, title:string}>}
 */
async function buildApp(credentials, { slug }) {
  let state;
  try {
    state = JSON.parse(credentials);
  } catch (_) {
    throw new Error('托管账号登录态无效');
  }
  if (!state || !Array.isArray(state.cookies) || !state.cookies.length) {
    throw new Error('托管账号登录态为空');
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

  try {
    await page.goto('https://www.qianwen.com/chat/workbench', {
      waitUntil: 'domcontentloaded',
      timeout: 45000,
    });
    await sleep(7000);

    const box = page.locator('div[contenteditable="true"], textarea').first();
    let ready = false;
    for (let i = 0; i < 5; i += 1) {
      await sleep(2500);
      if (await box.count()) {
        await box.click({ timeout: 8000 }).catch(() => {});
        ready = true;
        break;
      }
    }
    if (!ready) throw new Error('千问工作台输入框未就绪');

    const task = buildTask(slug);

    // 记录发送前的任务集合，之后只认新产生的那个
    const before = await parseCards(page).catch(() => ({ cards: [], tasks: [] }));
    const beforeIds = new Set((before.tasks || []).map((t) => t.id));
    log('existing tasks: ' + beforeIds.size);

    await box.fill(task).catch(async () => { await page.keyboard.type(task); });
    await sleep(600);
    await page
      .getByRole('button', { name: /发送任务|发送/ })
      .first()
      .click({ timeout: 15000 })
      .catch(async () => { await page.keyboard.press('Enter'); });

    log('task sent, slug=' + slug);

    let done = false;
    let targetTaskId = '';
    for (let i = 0; i < 48; i += 1) {
      await sleep(10000);
      const snap = await parseCards(page).catch(() => null);
      if (!snap) continue;
      const fresh = (snap.tasks || []).filter((t) => !beforeIds.has(t.id));
      if (!targetTaskId && fresh.length) {
        targetTaskId = fresh[0].id;
        log('new task: ' + targetTaskId);
      }
      const t = await page.evaluate(() => document.body.innerText || '');
      if (/积分|上限/.test(t) && /恢复/.test(t)) throw new Error('千问账号积分不足，请换账号');
      if (targetTaskId) {
        const cur = (snap.tasks || []).find((x) => x.id === targetTaskId);
        if (cur && /normal_complete/.test(cur.status)) {
          const hasCard = (snap.cards || []).some((c) => c.taskId === targetTaskId);
          if (hasCard) { done = true; break; }
        }
      }
    }
    if (!done) throw new Error('千问应用生成超时或未发布');

    await sleep(3000);
    const parsed = await parseCards(page);
    const cards = (parsed.cards || []).filter((c) => c.taskId === targetTaskId);
    if (!cards.length) throw new Error('新任务没有产出应用卡片（可能发布失败）');
    const latest = cards[0];
    if (!latest.preview_url) throw new Error('应用卡片缺少预览地址');

    log('built', latest.artifact_id, '->', latest.preview_url.slice(0, 90));
    return {
      previewUrl: latest.preview_url,
      artifactId: latest.artifact_id,
      taskId: latest.taskId,
      title: latest.title,
    };
  } finally {
    await ctx.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

module.exports = { buildApp };
