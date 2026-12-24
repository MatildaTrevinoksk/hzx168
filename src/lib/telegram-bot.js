'use strict';

const dns = require('dns');
try { dns.setDefaultResultOrder('ipv4first'); } catch (_) {}

const express = require('express');
const { pool } = require('../db/pool');
const plan = require('./plan');
const usdt = require('./usdt');
const { renderUsdtCard } = require('./payment-image');

const PUBLIC_ORIGIN = (process.env.PUBLIC_ORIGIN || 'https://air666888.cc').replace(/\/+$/, '');
const REGISTER_URL = PUBLIC_ORIGIN + '/register';
const LOGIN_URL = PUBLIC_ORIGIN + '/login';
const WEBHOOK_URL = PUBLIC_ORIGIN + '/api/telegram/webhook';

const botState = {
  enabled: false,
  running: false,
  mode: 'webhook',
  webhookUrl: WEBHOOK_URL,
  botUsername: (process.env.TELEGRAM_BOT_USERNAME || 'air666888_bot').replace(/^@/, ''),
  botId: null,
  lastUpdateAt: null,
  lastError: '',
  handledUpdates: 0,
};

function getToken() {
  return String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
}

function getWebhookSecret() {
  return String(process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
}

function formatBeijingTime(iso) {
  if (!iso) return '永久有效';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const bj = new Date(d.getTime() + 8 * 3600 * 1000);
  const y = bj.getUTCFullYear();
  const m = String(bj.getUTCMonth() + 1).padStart(2, '0');
  const day = String(bj.getUTCDate()).padStart(2, '0');
  const hh = String(bj.getUTCHours()).padStart(2, '0');
  const mm = String(bj.getUTCMinutes()).padStart(2, '0');
  const ss = String(bj.getUTCSeconds()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}:${ss} (北京时间)`;
}

// 套餐到期时间文案（北京时间）。永久套餐=长期有效；免费档=未开通/免费；已到期单独标注。
function planExpiryLabel(summary) {
  if (!summary) return '未开通（免费档）';
  if (summary.planActive) {
    if (summary.planPermanent || !summary.planExpiresAt) return '长期有效';
    return formatBeijingTime(summary.planExpiresAt);
  }
  if (summary.expired && summary.planExpiresAt) {
    return `已到期（原到期时间 ${formatBeijingTime(summary.planExpiresAt)}）`;
  }
  return '未开通（免费档）';
}

function planStatusLines(user, summary) {
  return [
    `📦 当前套餐：<b>${escapeHtml(summary.planName)}</b>`,
    `⏰ 套餐到期时间：<b>${escapeHtml(planExpiryLabel(summary))}</b>`,
  ];
}

function formatUsdt(v) {
  const n = Number(v || 0);
  if (!Number.isFinite(n)) return '0';
  return Number(n.toFixed(6)).toString();
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableNetworkErr(err) {
  if (!err) return false;
  const msg = String(err.message || '');
  const code = err.cause && err.cause.code ? String(err.cause.code) : '';
  return (
    err.name === 'TimeoutError' ||
    err.name === 'AbortError' ||
    /fetch failed|network|timeout|ECONNRESET|ETIMEDOUT|EAI_AGAIN|EPIPE|UND_ERR/i.test(msg + ' ' + code)
  );
}

async function tgApi(method, payload = {}, timeoutMs = 15000) {
  const token = getToken();
  if (!token) throw new Error('Telegram bot token not configured');
  const maxAttempts = method === 'answerCallbackQuery' ? 1 : 3;
  let lastErr = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const resp = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const data = await resp.json().catch(() => null);
      if (resp.ok && data && data.ok) {
        return data.result;
      }
      const desc = (data && data.description) || `HTTP ${resp.status}`;
      const err = new Error(`Telegram ${method} failed: ${desc}`);
      if ((resp.status === 429 || resp.status >= 500) && attempt + 1 < maxAttempts) {
        lastErr = err;
        await sleepMs(500 * (attempt + 1));
        continue;
      }
      throw err;
    } catch (err) {
      lastErr = err;
      if (attempt + 1 < maxAttempts && isRetryableNetworkErr(err)) {
        await sleepMs(450 * (attempt + 1));
        continue;
      }
      const causeCode = err && err.cause && err.cause.code ? ` [${err.cause.code}]` : '';
      if (causeCode && !String(err.message || '').includes(causeCode)) {
        throw new Error(`${err.message}${causeCode}`);
      }
      throw err;
    }
  }
  throw lastErr || new Error(`Telegram ${method} failed`);
}

const BACK_TO_MENU_BUTTON = { text: '🏠 返回主菜单', callback_data: 'menu' };

// 非主菜单页面统一追加「🏠 返回主菜单」；已有该按钮则不重复。
function withBackToMenu(replyMarkup) {
  let kb = replyMarkup;
  if (typeof kb === 'string') {
    try { kb = JSON.parse(kb); } catch (_) { kb = null; }
  }
  const rows = kb && Array.isArray(kb.inline_keyboard) ? kb.inline_keyboard.map((r) => r.slice()) : [];
  const has = rows.some((row) => row.some((b) => b && b.callback_data === 'menu' && String(b.text || '').includes('返回主菜单')));
  if (!has) rows.push([{ ...BACK_TO_MENU_BUTTON }]);
  return { ...(kb && typeof kb === 'object' ? kb : {}), inline_keyboard: rows };
}

async function sendText(chatId, text, replyMarkup = null, opts = {}) {
  if (!opts.mainMenu) replyMarkup = withBackToMenu(replyMarkup);
  const body = {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  };
  if (replyMarkup) body.reply_markup = replyMarkup;
  return tgApi('sendMessage', body);
}

async function sendPhotoBuffer(chatId, pngBuffer, caption, replyMarkup = null, opts = {}) {
  if (!opts.mainMenu) replyMarkup = withBackToMenu(replyMarkup);
  const token = getToken();
  if (!token) throw new Error('Telegram bot token not configured');
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const form = new FormData();
      form.append('chat_id', String(chatId));
      form.append('photo', new Blob([pngBuffer], { type: 'image/png' }), 'usdt-trc20-recharge.png');
      if (caption) {
        form.append('caption', caption);
        form.append('parse_mode', 'HTML');
      }
      if (replyMarkup) {
        form.append('reply_markup', JSON.stringify(replyMarkup));
      }
      const resp = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(20000),
      });
      const data = await resp.json().catch(() => null);
      if (resp.ok && data && data.ok) {
        return data.result;
      }
      const desc = (data && data.description) || `HTTP ${resp.status}`;
      const err = new Error(`Telegram sendPhoto failed: ${desc}`);
      if ((resp.status === 429 || resp.status >= 500) && attempt === 0) {
        lastErr = err;
        await sleepMs(600);
        continue;
      }
      throw err;
    } catch (err) {
      lastErr = err;
      if (attempt === 0 && isRetryableNetworkErr(err)) {
        await sleepMs(600);
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error('Telegram sendPhoto failed');
}

async function answerCallback(callbackQueryId, text = '') {
  try {
    await tgApi(
      'answerCallbackQuery',
      {
        callback_query_id: callbackQueryId,
        text: text || undefined,
        show_alert: false,
      },
      5000
    );
  } catch (_) {}
}

async function getBindingByTgId(tgUserId) {
  const r = await pool.query(
    `SELECT b.*, u.username, u.role, u.status, u.plan_code, u.plan_expires_at, u.balance_usdt
       FROM telegram_bindings b
       JOIN users u ON u.id = b.user_id
      WHERE b.tg_user_id = $1`,
    [tgUserId]
  );
  return r.rows[0] || null;
}

async function getBindingByUserId(userId) {
  const r = await pool.query('SELECT * FROM telegram_bindings WHERE user_id = $1', [userId]);
  return r.rows[0] || null;
}

async function getState(tgUserId) {
  const r = await pool.query('SELECT * FROM telegram_states WHERE tg_user_id = $1', [tgUserId]);
  return r.rows[0] || { tg_user_id: tgUserId, state: '', payload: {} };
}

async function setState(tgUserId, state, payload = {}) {
  await pool.query(
    `INSERT INTO telegram_states (tg_user_id, state, payload, updated_at)
     VALUES ($1, $2, $3::jsonb, NOW())
     ON CONFLICT (tg_user_id) DO UPDATE
       SET state = EXCLUDED.state,
           payload = EXCLUDED.payload,
           updated_at = NOW()`,
    [tgUserId, state || '', JSON.stringify(payload || {})]
  );
}

async function clearState(tgUserId) {
  await setState(tgUserId, '', {});
}

function plansTextBlock() {
  return [
    '<b>📦 air管理系统 套餐说明</b>',
    '',
    '<b>1) 免费档（默认档位 · 0 USDT）</b>',
    '• 注册即默认成为一级团队',
    '• 免费使用微信域名检测',
    '• 对话、客服与域名功能未开通前不可用',
    '',
    '<b>2) 一级团队套餐（2666 USDT / 月 · 30天）</b>',
    '• 无限制使用对话',
    '• 无限制坐席',
    '• 防洪域名池 + 三层轮询',
    '• 独立话务页（支持网页电话互打）',
    '• 开通后与正常一级团队一致',
  ].join('\n');
}

function mainMenuKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: '💰 查询余额', callback_data: 'balance' },
        { text: '💳 自助充值', callback_data: 'recharge_menu' },
      ],
      [
        { text: '📦 套餐说明', callback_data: 'show_plans' },
        { text: '🔄 查询到账', callback_data: 'check_payment' },
      ],
      [{ text: '🔓 更换绑定', callback_data: 'unbind_ask' }],
    ],
  };
}

function unboundKeyboard() {
  return {
    inline_keyboard: [
      [{ text: '注册链接', url: REGISTER_URL }],
      [{ text: '我已注册，绑定账号', callback_data: 'bind_start' }],
      [{ text: '套餐说明', callback_data: 'show_plans' }],
    ],
  };
}

function rechargeMenuKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: '100 USDT', callback_data: 'recharge_amt_100' },
        { text: '500 USDT', callback_data: 'recharge_amt_500' },
        { text: '1000 USDT', callback_data: 'recharge_amt_1000' },
      ],
      [
        { text: '2666 USDT (月套餐)', callback_data: 'recharge_amt_2666' },
        { text: '✏️ 自定义金额', callback_data: 'recharge_custom' },
      ],
      [{ text: '🏠 返回主菜单', callback_data: 'menu' }],
    ],
  };
}

async function sendWelcome(chatId, tgUser, startParam = '') {
  const binding = await getBindingByTgId(tgUser.id);

  let requestedAmount = null;
  if (startParam && /^recharge_([0-9]+(?:\.[0-9]{1,2})?)$/i.test(startParam)) {
    const val = Number(RegExp.$1);
    if (Number.isFinite(val) && val >= 1 && val <= 100000) {
      requestedAmount = val;
    }
  }

  if (!binding) {
    if (requestedAmount) {
      await setState(tgUser.id, 'pending_bind_for_recharge', { requestedAmount });
    } else {
      await clearState(tgUser.id);
    }
    const text = [
      '<b>您还没有注册或者绑定</b>',
      '',
      '欢迎使用 <b>air管理系统</b>，请选择下方操作：',
      requestedAmount ? `绑定完成后将为您继续生成 <b>${requestedAmount} USDT</b> 的充值订单。` : '',
    ]
      .filter(Boolean)
      .join('\n');
    await sendText(chatId, text, unboundKeyboard(), { mainMenu: true });
    return;
  }

  await clearState(tgUser.id);
  const summary = plan.getPlanSummary(binding);

  const header = [
    '<b>air管理系统</b>',
    '',
    `👤 已绑定账号：<code>${escapeHtml(binding.username)}</code>`,
    `💰 当前余额：<b>${formatUsdt(binding.balance_usdt)} USDT</b>`,
    ...planStatusLines(binding, summary),
  ].join('\n');

  await sendText(chatId, header, mainMenuKeyboard(), { mainMenu: true });

  if (requestedAmount) {
    await createAndSendRechargeOrder(chatId, binding, requestedAmount);
  }
}

async function sendBalanceInfo(chatId, binding) {
  try {
    const freshRes = await pool.query(
      'SELECT id, username, role, status, plan_code, plan_expires_at, balance_usdt FROM users WHERE id = $1',
      [binding.user_id]
    );
    const user = freshRes.rows[0];
    if (!user) {
      await sendText(chatId, '未找到已绑定的平台账号，请重新绑定。', unboundKeyboard());
      return;
    }
    const summary = plan.getPlanSummary(user);

    const text = [
      '<b>💰 账户余额</b>',
      '',
      `👤 账号：<code>${escapeHtml(user.username)}</code>`,
      `💵 可用余额：<b>${formatUsdt(user.balance_usdt)} USDT</b>`,
      ...planStatusLines(user, summary),
    ].join('\n');

    await sendText(chatId, text, {
      inline_keyboard: [
        [
          { text: '💳 自助充值', callback_data: 'recharge_menu' },
          { text: '🚀 续费/开通月套餐', callback_data: 'buy_plan_1' },
        ],
        [
          { text: '🔓 更换绑定', callback_data: 'unbind_ask' },
          { text: '🏠 返回主菜单', callback_data: 'menu' },
        ],
      ],
    });
  } catch (err) {
    console.error('[tg-bot] sendBalanceInfo error:', err && err.message ? err.message : err);
    await sendText(chatId, '余额查询暂时异常，请稍后重试。', mainMenuKeyboard()).catch(() => {});
  }
}

async function createAndSendRechargeOrder(chatId, binding, baseAmount) {
  const amt = Number(baseAmount);
  if (!Number.isFinite(amt) || amt < 1 || amt > 100000) {
    await sendText(chatId, '充值金额需在 1 ~ 100000 USDT 之间，请重新输入。');
    return;
  }
  const order = await usdt.createRecharge(binding.user_id, amt, 60);
  const pngBuffer = await renderUsdtCard({
    address: order.address,
    amount: order.amount,
    orderNo: order.order_no,
    network: order.network || 'TRC20',
    expireMinutes: 60,
  });

  const exactAmount = Number(order.amount).toFixed(4);
  const caption = [
    '<b>💳 air管理系统 · USDT-TRC20 自助充值</b>',
    '',
    `👤 平台账号：<code>${escapeHtml(binding.username)}</code>`,
    `🧾 订单编号：<code>${escapeHtml(order.order_no)}</code>`,
    `💵 充值基数：${formatUsdt(amt)} USDT`,
    `🎯 <b>精确应付金额：<code>${exactAmount}</code> USDT</b>`,
    `🌐 充值网络：<b>TRON (TRC20)</b>`,
    `📥 收款地址：<code>${escapeHtml(order.address)}</code>`,
    '⏳ 订单有效时间：60 分钟',
    '',
    '<b>⚠️ 重要提示：</b>',
    '1. 请务必按上方<b>精确金额（含小数尾数）</b>转账，系统凭唯一金额自动识别您的订单。',
    '2. 仅支持 USDT-TRC20，请勿转错链或币种。',
    '3. 系统每 25 秒自动监控链上到账，确认后自动入账并更新后台余额。',
  ].join('\n');

  await sendPhotoBuffer(chatId, pngBuffer, caption, {
    inline_keyboard: [
      [
        { text: '🔄 查询到账', callback_data: 'check_payment' },
        { text: '💰 查询余额', callback_data: 'balance' },
      ],
      [{ text: '🏠 返回主菜单', callback_data: 'menu' }],
    ],
  });
}

async function handleBuyPlanWithBalance(chatId, binding, months = 1) {
  const m = Math.max(1, Math.min(12, Math.floor(Number(months) || 1)));
  const cost = plan.PRO_PRICE_USDT * m;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cur = await client.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [binding.user_id]);
    const user = cur.rows[0];
    if (!user) throw new Error('用户不存在');
    const bal = Number(user.balance_usdt || 0);
    if (bal + 1e-9 < cost) {
      await client.query('ROLLBACK');
      await sendText(
        chatId,
        [
          '<b>⚠️ 余额不足，无法开通套餐</b>',
          '',
          `当前余额：<b>${formatUsdt(bal)} USDT</b>`,
          `套餐所需：<b>${cost} USDT</b>（${m} 个月）`,
          `还需充值：<b>${formatUsdt(Math.max(1, Math.ceil((cost - bal) * 100) / 100))} USDT</b>`,
        ].join('\n'),
        {
          inline_keyboard: [
            [{ text: `💳 立即充值 ${cost} USDT`, callback_data: `recharge_amt_${cost}` }],
            [{ text: '✏️ 自定义充值金额', callback_data: 'recharge_custom' }],
            [{ text: '🏠 返回主菜单', callback_data: 'menu' }],
          ],
        }
      );
      return;
    }

    const after = Number((bal - cost).toFixed(6));
    await client.query('UPDATE users SET balance_usdt = $1, updated_at = NOW() WHERE id = $2', [after, user.id]);
    await client.query(
      `INSERT INTO balance_logs (user_id, kind, currency, amount, balance_after, ref_type, ref_id, remark)
       VALUES ($1, 'plan_purchase', 'USDT', $2, $3, 'plan_pro', NULL, $4)`,
      [user.id, -cost, after, `TG 机器人余额开通/续费一级团队套餐（${m}个月）`]
    );
    const updatedUser = await plan.activateProPlan(user.id, m, client);
    await client.query('COMMIT');

    const summary = plan.getPlanSummary(updatedUser);
    await sendText(
      chatId,
      [
        '<b>✅ 一级团队套餐开通/续费成功！</b>',
        '',
        `👤 平台账号：<code>${escapeHtml(updatedUser.username)}</code>`,
        `💸 本次扣除：<b>${cost} USDT</b>`,
        `💰 剩余余额：<b>${formatUsdt(after)} USDT</b>`,
        `⏰ 套餐到期：${escapeHtml(planExpiryLabel(summary))}`,
        '',
        '对话、客服管理、防洪域名池与独立话务页已全部解锁。',
      ].join('\n'),
      mainMenuKeyboard()
    );
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    await sendText(chatId, `开通失败：${escapeHtml(err && err.message ? err.message : '服务器错误')}`, mainMenuKeyboard());
  } finally {
    client.release();
  }
}

async function sendPlansInfo(chatId, binding) {
  if (!binding) {
    await sendText(chatId, plansTextBlock(), unboundKeyboard());
    return;
  }
  const freshRes = await pool.query('SELECT * FROM users WHERE id = $1', [binding.user_id]);
  const user = freshRes.rows[0] || binding;
  const summary = plan.getPlanSummary(user);
  const text = [
    '<b>📦 air管理系统 · 我的套餐</b>',
    '',
    `👤 平台账号：<code>${escapeHtml(user.username)}</code>`,
    ...planStatusLines(user, summary),
    `💰 当前余额：<b>${formatUsdt(user.balance_usdt)} USDT</b>`,
    '',
    plansTextBlock(),
  ].join('\n');
  await sendText(chatId, text, {
    inline_keyboard: [
      [{ text: '🚀 使用余额开通/续费 1 个月 (2666 USDT)', callback_data: 'buy_plan_1' }],
      [
        { text: '💳 去充值 USDT', callback_data: 'recharge_menu' },
        { text: '🏠 返回主菜单', callback_data: 'menu' },
      ],
    ],
  });
}

async function handleBindUsernameInput(chatId, tgUser, rawUsername) {
  const username = String(rawUsername || '').trim();
  if (!/^[a-zA-Z0-9_]{3,32}$/.test(username)) {
    await sendText(
      chatId,
      '用户名格式不正确（应为 3-32 位字母、数字或下划线）。请重新发送您的平台用户名，或先前往注册：\n' + REGISTER_URL,
      unboundKeyboard()
    );
    return;
  }

  const r = await pool.query('SELECT * FROM users WHERE username = $1 AND role = $2', [username, 'user']);
  const user = r.rows[0];
  if (!user) {
    await sendText(
      chatId,
      `未找到平台账号 <code>${escapeHtml(username)}</code>。\n如果您尚未注册，请先前往注册：${REGISTER_URL}\n注册后再发送用户名进行绑定。`,
      unboundKeyboard()
    );
    return;
  }
  if (user.status !== 'enabled') {
    await sendText(chatId, '该平台账号已被停用，无法绑定。');
    return;
  }

  const existing = await getBindingByUserId(user.id);
  if (existing && String(existing.tg_user_id) !== String(tgUser.id)) {
    await sendText(chatId, '该平台账号已绑定其他 Telegram 账号。如需换绑，请先用原 Telegram 账号解绑或联系管理员。');
    return;
  }

  const prev = await getState(tgUser.id);
  const requestedAmount = prev && prev.payload && prev.payload.requestedAmount ? prev.payload.requestedAmount : null;
  await setState(tgUser.id, 'await_bind_confirm', {
    userId: user.id,
    username: user.username,
    requestedAmount,
  });

  const summary = plan.getPlanSummary(user);
  await sendText(
    chatId,
    [
      '<b>🔗 请确认绑定以下 air管理系统 账号</b>',
      '',
      `• 平台用户名：<code>${escapeHtml(user.username)}</code>`,
      `• 当前套餐：${escapeHtml(summary.planName)}`,
      `• 套餐到期时间：${escapeHtml(planExpiryLabel(summary))}`,
      `• 当前余额：${formatUsdt(user.balance_usdt)} USDT`,
      '',
      '确认无误后，请点击下方按钮完成绑定：',
    ].join('\n'),
    {
      inline_keyboard: [
        [
          { text: '✅ 确认绑定该账号', callback_data: 'bind_confirm' },
          { text: '❌ 取消重填', callback_data: 'bind_cancel' },
        ],
      ],
    }
  );
}

async function handleCallback(cb) {
  const tgUser = cb.from;
  const chatId = cb.message && cb.message.chat && cb.message.chat.id;
  const data = String(cb.data || '');
  if (!tgUser || !chatId) return;

  answerCallback(cb.id).catch(() => {});

  if (data === 'menu') {
    await sendWelcome(chatId, tgUser, '');
    return;
  }

  if (data === 'show_plans') {
    const binding = await getBindingByTgId(tgUser.id);
    await sendPlansInfo(chatId, binding);
    return;
  }

  if (data === 'bind_start') {
    const prev = await getState(tgUser.id);
    const requestedAmount = prev && prev.payload && prev.payload.requestedAmount ? prev.payload.requestedAmount : null;
    await setState(tgUser.id, 'await_bind_username', { requestedAmount });
    await sendText(chatId, '请直接发送您在 <b>air管理系统</b> 注册的用户名（例如 <code>myteam88</code>）：');
    return;
  }

  if (data === 'bind_cancel') {
    const prev = await getState(tgUser.id);
    const requestedAmount = prev && prev.payload && prev.payload.requestedAmount ? prev.payload.requestedAmount : null;
    await setState(tgUser.id, 'await_bind_username', { requestedAmount });
    await sendText(chatId, '已取消。请重新发送您的平台用户名：');
    return;
  }

  if (data === 'bind_confirm') {
    const st = await getState(tgUser.id);
    if (!st || st.state !== 'await_bind_confirm' || !st.payload || !st.payload.userId) {
      await sendText(chatId, '绑定会话已失效，请重新发送您的平台用户名。', unboundKeyboard());
      return;
    }
    const { userId, username, requestedAmount } = st.payload;
    await pool.query(
      `INSERT INTO telegram_bindings (tg_user_id, tg_username, tg_first_name, user_id, bound_at, updated_at)
       VALUES ($1, $2, $3, $4, NOW(), NOW())
       ON CONFLICT (tg_user_id) DO UPDATE
         SET tg_username = EXCLUDED.tg_username,
             tg_first_name = EXCLUDED.tg_first_name,
             user_id = EXCLUDED.user_id,
             updated_at = NOW()`,
      [tgUser.id, tgUser.username || '', tgUser.first_name || '', userId]
    );
    await clearState(tgUser.id);
    await sendText(
      chatId,
      `✅ 绑定成功！已关联 air管理系统 账号：<code>${escapeHtml(username)}</code>`,
      mainMenuKeyboard()
    );
    if (requestedAmount) {
      const binding = await getBindingByTgId(tgUser.id);
      if (binding) {
        await createAndSendRechargeOrder(chatId, binding, requestedAmount);
      }
    }
    return;
  }

  const binding = await getBindingByTgId(tgUser.id);
  if (!binding) {
    await sendWelcome(chatId, tgUser, '');
    return;
  }

  if (data === 'balance') {
    await sendBalanceInfo(chatId, binding);
    return;
  }

  if (data === 'recharge_menu') {
    await clearState(tgUser.id);
    await sendText(
      chatId,
      [
        '<b>💳 USDT-TRC20 自助充值</b>',
        '',
        `👤 当前账号：<code>${escapeHtml(binding.username)}</code>`,
        `💰 当前余额：<b>${formatUsdt(binding.balance_usdt)} USDT</b>`,
        '',
        '请选择下方常用充值金额，或点击「✏️ 自定义充值金额」手动输入：',
      ].join('\n'),
      rechargeMenuKeyboard()
    );
    return;
  }

  if (data === 'recharge_custom') {
    await setState(tgUser.id, 'await_recharge_amount', {});
    await sendText(chatId, '请输入您要充值的 USDT 金额（支持 1 ~ 100000，例如输入 <code>200</code> 或 <code>2666</code>）：');
    return;
  }

  if (/^recharge_amt_([0-9]+)$/.test(data)) {
    const amt = Number(RegExp.$1);
    await clearState(tgUser.id);
    await createAndSendRechargeOrder(chatId, binding, amt);
    return;
  }

  if (data === 'buy_plan_1') {
    await handleBuyPlanWithBalance(chatId, binding, 1);
    return;
  }

  if (data === 'check_payment') {
    try {
      const r = await usdt.triggerManualCheck({ userId: binding.user_id });
      const fresh = await pool.query('SELECT balance_usdt FROM users WHERE id = $1', [binding.user_id]);
      const bal = fresh.rows[0] ? fresh.rows[0].balance_usdt : binding.balance_usdt;
      const latest = await pool.query(
        'SELECT order_no, amount, status, received, paid_at FROM usdt_orders WHERE user_id = $1 ORDER BY id DESC LIMIT 3',
        [binding.user_id]
      );
      let statusLine;
      if (r && r.matched > 0) {
        statusLine = `✅ 本次新匹配到账 <b>${r.matched}</b> 笔订单，余额已更新！`;
      } else if (r && r.noPending) {
        statusLine = 'ℹ️ 当前暂无待付款订单。如需充值请点击「💳 自助充值」。';
      } else if (r && r.error) {
        console.warn('[tg-bot] check_payment chain notice:', r.error);
        statusLine = `⚠️ 链上节点暂时繁忙（${escapeHtml(r.error)}），请 15 秒后再试；后台每 25 秒会自动监控入账。`;
      } else if (r && r.throttled) {
        statusLine = '⏳ 查询过于频繁，请稍候几秒再试（后台每 25 秒自动监控中）。';
      } else {
        statusLine = '⏳ 暂未查到新的已确认到账（TRC20 通常需 1 分钟左右确认，后台持续自动监控）。';
      }
      const lines = [
        '<b>🔄 到账查询结果</b>',
        '',
        `💰 当前余额：<b>${formatUsdt(bal)} USDT</b>`,
        statusLine,
      ];
      if (latest.rows.length) {
        lines.push('', '<b>最近订单：</b>');
        for (const o of latest.rows) {
          const stLabel = o.status === 'paid' ? '✅ 已到账' : (o.status === 'pending' ? '⏳ 待付款' : '⚪ 已过期');
          lines.push(`• <code>${escapeHtml(o.order_no)}</code> | ${Number(o.amount).toFixed(4)} USDT | ${stLabel}`);
        }
      }
      await sendText(chatId, lines.join('\n'), mainMenuKeyboard());
    } catch (err) {
      console.error('[tg-bot] check_payment error:', err && err.message ? err.message : err);
      await sendText(chatId, '到账查询暂时异常，请稍后重试（后台每 25 秒仍会自动监控入账）。', mainMenuKeyboard()).catch(() => {});
    }
    return;
  }

  if (data === 'unbind_ask') {
    await sendText(
      chatId,
      `确定要解绑当前平台账号 <code>${escapeHtml(binding.username)}</code> 吗？解绑后可重新绑定其他账号。`,
      {
        inline_keyboard: [
          [
            { text: '✅ 确认解绑', callback_data: 'unbind_do' },
            { text: '❌ 取消', callback_data: 'menu' },
          ],
        ],
      }
    );
    return;
  }

  if (data === 'unbind_do') {
    await pool.query('DELETE FROM telegram_bindings WHERE tg_user_id = $1', [tgUser.id]);
    await clearState(tgUser.id);
    await sendText(chatId, '已解除绑定。您可以随时点击下方按钮绑定新的平台账号。', unboundKeyboard());
    return;
  }
}

async function handleMessage(msg) {
  const tgUser = msg.from;
  const chatId = msg.chat && msg.chat.id;
  if (!tgUser || !chatId || !msg.text) return;
  if (msg.chat.type && msg.chat.type !== 'private') return;

  const text = String(msg.text).trim();

  if (text.startsWith('/start')) {
    const param = text.split(/\s+/)[1] || '';
    await sendWelcome(chatId, tgUser, param);
    return;
  }
  if (text === '/plans' || text === '/plan') {
    const binding = await getBindingByTgId(tgUser.id);
    await sendPlansInfo(chatId, binding);
    return;
  }
  if (text === '/bind') {
    await setState(tgUser.id, 'await_bind_username', {});
    await sendText(chatId, '请直接发送您在 <b>air管理系统</b> 注册的用户名：');
    return;
  }

  const binding = await getBindingByTgId(tgUser.id);
  const st = await getState(tgUser.id);

  if (text === '/balance') {
    if (!binding) return sendWelcome(chatId, tgUser, '');
    return sendBalanceInfo(chatId, binding);
  }
  if (text === '/recharge') {
    if (!binding) return sendWelcome(chatId, tgUser, '');
    await clearState(tgUser.id);
    return sendText(
      chatId,
      `<b>💳 USDT-TRC20 自助充值</b>\n当前账号：<code>${escapeHtml(binding.username)}</code>\n当前余额：<b>${formatUsdt(binding.balance_usdt)} USDT</b>\n\n请选择充值金额或自定义输入：`,
      rechargeMenuKeyboard()
    );
  }

  if (st.state === 'await_bind_username' || (!binding && /^[a-zA-Z0-9_]{3,32}$/.test(text))) {
    await handleBindUsernameInput(chatId, tgUser, text);
    return;
  }

  if (binding && st.state === 'await_recharge_amount') {
    const num = Number(text);
    if (!Number.isFinite(num) || num < 1 || num > 100000) {
      await sendText(chatId, '金额无效，请输入 1 ~ 100000 之间的数字（例如 <code>100</code> 或 <code>2666</code>）：');
      return;
    }
    await clearState(tgUser.id);
    await createAndSendRechargeOrder(chatId, binding, num);
    return;
  }

  if (!binding) {
    await sendWelcome(chatId, tgUser, '');
  } else {
    await sendText(chatId, '请点击下方菜单按钮进行操作：', mainMenuKeyboard(), { mainMenu: true });
  }
}

async function handleUpdate(u) {
  if (!u || typeof u !== 'object') return;
  botState.lastUpdateAt = new Date().toISOString();
  botState.handledUpdates += 1;
  if (u.callback_query) {
    await handleCallback(u.callback_query);
  } else if (u.message) {
    await handleMessage(u.message);
  }
}

async function notifyOrderPaid({ order, received, isPlanOrder, newBalance }) {
  try {
    if (!getToken() || !order || !order.user_id) return;
    const binding = await getBindingByUserId(order.user_id);
    if (!binding) return;
    const text = isPlanOrder
      ? [
          '<b>✅ 套餐支付已到账并自动开通！</b>',
          `🧾 订单号：<code>${escapeHtml(order.order_no)}</code>`,
          `💵 实收金额：<b>${formatUsdt(received)} USDT</b>`,
        ].join('\n')
      : [
          '<b>✅ USDT 充值已到账并更新至后台余额！</b>',
          '',
          `🧾 订单号：<code>${escapeHtml(order.order_no)}</code>`,
          `💵 实收金额：<b>+${formatUsdt(received)} USDT</b>`,
          `💰 当前余额：<b>${formatUsdt(newBalance)} USDT</b>`,
          '',
          '您可前往后台或直接点击下方按钮开通/续费 2666 USDT/月 套餐。',
        ].join('\n');
    await sendText(binding.tg_user_id, text, mainMenuKeyboard());
  } catch (err) {
    console.error('[tg-bot] notifyOrderPaid error:', err && err.message ? err.message : err);
  }
}

// ===== 套餐到期前 7 天提醒（Telegram 主动推送，按北京时间每天一次，仅一级团队） =====
const REMIND_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const REMIND_CHECK_INTERVAL_MS = 10 * 60 * 1000;
const REMIND_FIRST_DELAY_MS = 60 * 1000;
let remindTimer = null;
let remindFirstTimer = null;
let remindRunning = false;
let remindSchemaReady = false;

function beijingDayKey(d = new Date()) {
  return new Date(d.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

async function ensureReminderSchema() {
  if (remindSchemaReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS telegram_plan_reminders (
      user_id integer PRIMARY KEY,
      tg_user_id bigint NOT NULL,
      plan_expires_at timestamptz,
      last_remind_day date,
      claimed_at timestamptz,
      sent_at timestamptz,
      last_error text,
      updated_at timestamptz NOT NULL DEFAULT NOW()
    )
  `);
  remindSchemaReady = true;
}

// 与后台弹窗 /hzx-plan-renew.js 一致：role=user 的一级团队、有到期日、未到期、距到期 <= 7 天。客服在 agents 表，不会绑定 TG。
function shouldRemindUser(u, now = Date.now()) {
  if (!u || u.role !== 'user' || u.status !== 'enabled') return false;
  if (String(u.plan_code || '').toLowerCase() !== plan.PLAN_PRO) return false;
  if (!u.plan_expires_at) return false;
  const exp = new Date(u.plan_expires_at).getTime();
  if (!Number.isFinite(exp)) return false;
  if (exp <= now) return false;
  return exp - now <= REMIND_WINDOW_MS;
}

async function listReminderCandidates() {
  const r = await pool.query(
    `SELECT b.tg_user_id, b.user_id, u.username, u.role, u.status, u.plan_code, u.plan_expires_at, u.balance_usdt
       FROM telegram_bindings b
       JOIN users u ON u.id = b.user_id
      WHERE u.role = 'user'
        AND u.status = 'enabled'
        AND lower(coalesce(u.plan_code, '')) = 'pro'
        AND u.plan_expires_at IS NOT NULL
        AND u.plan_expires_at > NOW()
        AND u.plan_expires_at <= NOW() + INTERVAL '7 days'`
  );
  return r.rows.filter((row) => shouldRemindUser(row));
}

// 原子占位：同一用户同一北京日期只会有一个调用拿到占位（服务重启也不会重复发）。
// 若占位后进程崩溃且一直未标记发送成功，30 分钟后允许重新占位。
async function claimReminderSlot(row, day) {
  const r = await pool.query(
    `INSERT INTO telegram_plan_reminders (user_id, tg_user_id, plan_expires_at, last_remind_day, claimed_at, updated_at)
     VALUES ($1, $2, $3, $4::date, NOW(), NOW())
     ON CONFLICT (user_id) DO UPDATE
       SET tg_user_id = EXCLUDED.tg_user_id,
           plan_expires_at = EXCLUDED.plan_expires_at,
           last_remind_day = EXCLUDED.last_remind_day,
           claimed_at = NOW(),
           updated_at = NOW()
       WHERE telegram_plan_reminders.last_remind_day IS DISTINCT FROM EXCLUDED.last_remind_day
          OR ((telegram_plan_reminders.sent_at IS NULL
               OR telegram_plan_reminders.sent_at < telegram_plan_reminders.claimed_at)
              AND telegram_plan_reminders.claimed_at < NOW() - INTERVAL '30 minutes')
     RETURNING user_id`,
    [row.user_id, row.tg_user_id, row.plan_expires_at, day]
  );
  return r.rowCount > 0;
}

function buildReminderText(row, summary) {
  const exp = new Date(row.plan_expires_at).getTime();
  const daysLeft = Math.max(1, Math.ceil((exp - Date.now()) / (24 * 3600 * 1000)));
  return [
    '<b>⏰ 套餐即将到期提醒</b>',
    '',
    `👤 平台账号：<code>${escapeHtml(row.username)}</code>`,
    ...planStatusLines(row, summary),
    `📅 剩余约 <b>${daysLeft}</b> 天`,
    `💰 当前余额：<b>${formatUsdt(row.balance_usdt)} USDT</b>`,
    '',
    '为避免到期后对话、客服与域名等功能不可用，请及时续费一级团队套餐（2666 USDT / 月）。',
  ].join('\n');
}

function reminderKeyboard() {
  return {
    inline_keyboard: [
      [{ text: '🚀 使用余额续费 1 个月 (2666 USDT)', callback_data: 'buy_plan_1' }],
      [
        { text: '💳 自助充值 USDT', callback_data: 'recharge_menu' },
        { text: '📦 查看我的套餐', callback_data: 'show_plans' },
      ],
    ],
  };
}

async function runPlanExpiryReminders({ dryRun = false, send = sendText } = {}) {
  if (!getToken() && !dryRun) return { skipped: 'disabled' };
  await ensureReminderSchema();
  const day = beijingDayKey();
  const rows = await listReminderCandidates();
  const result = { day, candidates: rows.length, sent: 0, alreadyToday: 0, failed: 0, dryRun: [] };
  for (const row of rows) {
    if (dryRun) {
      const prev = await pool.query(
        "SELECT to_char(last_remind_day, 'YYYY-MM-DD') AS d, sent_at FROM telegram_plan_reminders WHERE user_id = $1",
        [row.user_id]
      );
      result.dryRun.push({
        username: row.username,
        expiresAt: formatBeijingTime(row.plan_expires_at),
        lastRemindDay: prev.rows[0] ? prev.rows[0].d : null,
        alreadySentToday: !!(prev.rows[0] && prev.rows[0].d === day && prev.rows[0].sent_at),
        text: buildReminderText(row, plan.getPlanSummary(row)),
      });
      continue;
    }
    if (!(await claimReminderSlot(row, day))) {
      result.alreadyToday += 1;
      continue;
    }
    try {
      await send(row.tg_user_id, buildReminderText(row, plan.getPlanSummary(row)), reminderKeyboard());
      await pool.query(
        'UPDATE telegram_plan_reminders SET sent_at = NOW(), last_error = NULL, updated_at = NOW() WHERE user_id = $1',
        [row.user_id]
      );
      result.sent += 1;
      console.log(`[tg-bot] plan expiry reminder sent to ${row.username} (day ${day})`);
    } catch (err) {
      result.failed += 1;
      const msg = err && err.message ? err.message : String(err);
      // 发送失败：释放当天占位，下次检查时重试
      await pool
        .query(
          'UPDATE telegram_plan_reminders SET last_remind_day = NULL, claimed_at = NULL, last_error = $2, updated_at = NOW() WHERE user_id = $1',
          [row.user_id, msg.slice(0, 500)]
        )
        .catch(() => {});
      console.error(`[tg-bot] plan expiry reminder failed for ${row.username}:`, msg);
    }
  }
  return result;
}

async function reminderTick() {
  if (remindRunning || !botState.running) return;
  remindRunning = true;
  try {
    await runPlanExpiryReminders();
  } catch (err) {
    console.error('[tg-bot] reminder tick error:', err && err.message ? err.message : err);
  } finally {
    remindRunning = false;
  }
}

function startPlanExpiryReminderScheduler() {
  if (remindTimer) return;
  remindFirstTimer = setTimeout(reminderTick, REMIND_FIRST_DELAY_MS);
  remindFirstTimer.unref();
  remindTimer = setInterval(reminderTick, REMIND_CHECK_INTERVAL_MS);
  remindTimer.unref();
  console.log('[tg-bot] plan expiry reminder scheduler started (every 10 min, once per Beijing day)');
}

function stopPlanExpiryReminderScheduler() {
  if (remindTimer) clearInterval(remindTimer);
  if (remindFirstTimer) clearTimeout(remindFirstTimer);
  remindTimer = null;
  remindFirstTimer = null;
}

// 处理用户消息时出错：给用户一条带「返回主菜单」的提示，避免用户以为机器人没有反应。
async function notifyUpdateError(update) {
  const msg = update && (update.message || (update.callback_query && update.callback_query.message));
  const chat = msg && msg.chat;
  if (!chat || !chat.id || (chat.type && chat.type !== 'private')) return;
  await sendText(chat.id, '操作暂时失败，请稍后重试，或点击下方「🏠 返回主菜单」。');
}

function createWebhookRouter() {
  const router = express.Router();
  router.post('/webhook', (req, res) => {
    const expected = getWebhookSecret();
    const got = String(req.headers['x-telegram-bot-api-secret-token'] || '');
    if (!expected || got !== expected) {
      return res.status(403).json({ code: 403, message: 'forbidden' });
    }
    res.json({ ok: true });
    const update = req.body;
    handleUpdate(update).catch((err) => {
      botState.lastError = err && err.message ? err.message : String(err);
      console.error('[tg-bot] webhook update error:', botState.lastError);
      notifyUpdateError(update).catch(() => {});
    });
  });
  return router;
}

async function startTelegramBot() {
  const token = getToken();
  if (!token) {
    botState.enabled = false;
    botState.running = false;
    console.warn('[tg-bot] TELEGRAM_BOT_TOKEN not set, bot disabled');
    return;
  }
  botState.enabled = true;
  botState.running = true;
  startPlanExpiryReminderScheduler();
  usdt.setOnOrderPaid(notifyOrderPaid);

  try {
    const me = await tgApi('getMe');
    botState.botId = me.id;
    botState.botUsername = me.username || botState.botUsername;
    await tgApi('setMyCommands', {
      commands: [
        { command: 'start', description: '主菜单' },
        { command: 'balance', description: '查询余额' },
        { command: 'recharge', description: '自助充值' },
        { command: 'plans', description: '套餐说明' },
      ],
    });
    const secret = getWebhookSecret();
    await tgApi('setWebhook', {
      url: WEBHOOK_URL,
      secret_token: secret || undefined,
      allowed_updates: ['message', 'callback_query'],
      drop_pending_updates: false,
    });
    botState.lastError = '';
    console.log(`[tg-bot] webhook active @${botState.botUsername} (id=${botState.botId}) -> ${WEBHOOK_URL}`);
  } catch (err) {
    botState.lastError = err && err.message ? err.message : String(err);
    console.error('[tg-bot] startup error:', botState.lastError);
  }
}

function stopTelegramBot() {
  botState.running = false;
  stopPlanExpiryReminderScheduler();
}

function getStatus() {
  return { ...botState };
}

module.exports = {
  startTelegramBot,
  stopTelegramBot,
  createWebhookRouter,
  getStatus,
  getBindingByUserId,
  getBindingByTgId,
  plansTextBlock,
  planExpiryLabel,
  shouldRemindUser,
  runPlanExpiryReminders,
  beijingDayKey,
  _handleUpdateForTest: handleUpdate,
};
