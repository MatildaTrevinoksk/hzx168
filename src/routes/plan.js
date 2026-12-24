'use strict';

const express = require('express');
const { pool } = require('../db/pool');
const { required, requireRole, publicUser } = require('../middleware/auth');
const plan = require('../lib/plan');
const usdt = require('../lib/usdt');
const balance = require('../lib/balance');
const telegramBot = require('../lib/telegram-bot');

const teamRouter = express.Router();
teamRouter.use(required, requireRole('user'));

/** 获取当前套餐状态、两档套餐介绍、收款配置、进行中订单与最近订单 */
teamRouter.get('/', async (req, res) => {
  try {
    const s = await usdt.getSettings();
    const activeOrder = await usdt.getActivePlanOrder(req.user.id);
    const orders = await usdt.listUserOrders(req.user.id, { page: 1, pageSize: 20 });
    const bal = await balance.getBalance(req.user.id);
    const logs = await balance.listLogs(req.user.id, { page: 1, pageSize: 20 });
    const binding = await telegramBot.getBindingByUserId(req.user.id);
    const botStatus = telegramBot.getStatus();
    const monitor = usdt.getMonitorStatus();
    res.json({
      code: 0,
      data: {
        current: plan.getPlanSummary(req.user),
        plans: plan.PLANS,
        balance: bal,
        balanceLogs: logs.items,
        telegram: {
          botUsername: botStatus.botUsername || 'air666888_bot',
          botUrl: 'https://t.me/' + (botStatus.botUsername || 'air666888_bot'),
          bound: Boolean(binding),
          tgUsername: binding ? binding.tg_username : '',
        },
        usdt: {
          address: s.address,
          network: s.network,
          currency: s.currency,
        },
        activeOrder,
        orders: orders.items,
        monitor: {
          running: monitor.running,
          lastSuccessAt: monitor.lastSuccessAt,
          lastCheckAt: monitor.lastCheckAt,
          intervalSec: Math.round(monitor.intervalMs / 1000),
        },
      },
    });
  } catch (err) {
    console.error('[plan] get', err);
    res.status(500).json({ code: 500, message: err.message || '加载失败' });
  }
});

/** 创建（或获取）2666 USDT/月 套餐订单 */
teamRouter.post('/order', async (req, res) => {
  try {
    const months = Math.max(1, Math.min(12, Math.floor(Number((req.body || {}).months) || 1)));
    const forceNew = Boolean((req.body || {}).forceNew);
    const order = await usdt.createPlanOrder(req.user.id, months, { forceNew });
    res.json({ code: 0, data: order });
  } catch (err) {
    res.status(400).json({ code: 400, message: err.message || '创建订单失败' });
  }
});

/** 取消待付订单 */
teamRouter.post('/order/:id/cancel', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ code: 400, message: '订单号无效' });
    }
    const order = await usdt.cancelOrder(req.user.id, id);
    if (!order) return res.status(404).json({ code: 404, message: '未找到待付款订单' });
    res.json({ code: 0, data: order });
  } catch (err) {
    res.status(400).json({ code: 400, message: err.message || '取消失败' });
  }
});

/** 立即查询链上到账并刷新套餐状态 */
teamRouter.post('/check', async (req, res) => {
  try {
    const checkRes = await usdt.triggerManualCheck();
    const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [req.user.id]);
    const freshUser = rows[0] || req.user;
    const activeOrder = await usdt.getActivePlanOrder(req.user.id);
    const orders = await usdt.listUserOrders(req.user.id, { page: 1, pageSize: 20 });
    res.json({
      code: 0,
      data: {
        matched: checkRes.matched || 0,
        throttled: Boolean(checkRes.throttled),
        current: plan.getPlanSummary(freshUser),
        user: publicUser(freshUser),
        activeOrder,
        orders: orders.items,
      },
    });
  } catch (err) {
    res.status(400).json({ code: 400, message: err.message || '查询失败' });
  }
});

/** 用户提交 TxID 认领订单 */
teamRouter.post('/claim', async (req, res) => {
  try {
    const { orderId, txid } = req.body || {};
    if (!orderId || !txid) {
      return res.status(400).json({ code: 400, message: '请填写订单号和交易哈希 (TxID)' });
    }
    const result = await usdt.claimByTxid(req.user.id, Number(orderId), String(txid).trim());
    const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [req.user.id]);
    const freshUser = rows[0] || req.user;
    res.json({
      code: 0,
      message: result.already ? '该订单已完成到账' : '到账验证成功，套餐已开通',
      data: {
        ...result,
        current: plan.getPlanSummary(freshUser),
        user: publicUser(freshUser),
      },
    });
  } catch (err) {
    res.status(400).json({ code: 400, message: err.message || '认领失败' });
  }
});


/** 使用账户 USDT 余额开通/续费一级团队套餐 */
teamRouter.post('/buy-with-balance', async (req, res) => {
  const months = Math.max(1, Math.min(12, Math.floor(Number((req.body || {}).months) || 1)));
  const cost = plan.PRO_PRICE_USDT * months;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cur = await client.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [req.user.id]);
    const user = cur.rows[0];
    if (!user) {
      await client.query('ROLLBACK');
      return res.status(404).json({ code: 404, message: '用户不存在' });
    }
    const bal = Number(user.balance_usdt || 0);
    if (bal + 1e-9 < cost) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        code: 400,
        message: `余额不足：当前余额 ${Number(bal.toFixed(6))} USDT，需要 ${cost} USDT，请先前往 TG 机器人充值`,
      });
    }
    const after = Number((bal - cost).toFixed(6));
    await client.query('UPDATE users SET balance_usdt = $1, updated_at = NOW() WHERE id = $2', [after, user.id]);
    await client.query(
      `INSERT INTO balance_logs (user_id, kind, currency, amount, balance_after, ref_type, ref_id, remark)
       VALUES ($1, 'plan_purchase', 'USDT', $2, $3, 'plan_pro', NULL, $4)`,
      [user.id, -cost, after, `余额开通/续费一级团队套餐（${months}个月）`]
    );
    const updatedUser = await plan.activateProPlan(user.id, months, client);
    await client.query('COMMIT');
    return res.json({
      code: 0,
      message: `套餐开通成功，已扣除 ${cost} USDT`,
      data: {
        current: plan.getPlanSummary(updatedUser),
        user: publicUser(updatedUser),
        balance: { usdt: after, cny: Number(updatedUser.balance_cny || 0) },
      },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return res.status(500).json({ code: 500, message: err.message || '开通失败' });
  } finally {
    client.release();
  }
});

// ---------- 超管 ----------
const adminRouter = express.Router();
adminRouter.use(required, requireRole('super_admin'));

adminRouter.get('/monitor', async (req, res) => {
  try {
    const s = await usdt.getSettings();
    const status = usdt.getMonitorStatus();
    let recentTransfers = [];
    if (req.query.live === '1' && s.address) {
      recentTransfers = await usdt.fetchIncoming(s.address, 10);
    }
    res.json({ code: 0, data: { settings: s, monitor: status, recentTransfers } });
  } catch (err) {
    res.status(500).json({ code: 500, message: err.message });
  }
});

adminRouter.post('/check', async (req, res) => {
  try {
    const r = await usdt.autoMatch({ forceFetch: true });
    res.json({ code: 0, data: { ...r, monitor: usdt.getMonitorStatus() } });
  } catch (err) {
    res.status(500).json({ code: 500, message: err.message });
  }
});

adminRouter.get('/orders', async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));
    const offset = (page - 1) * pageSize;
    const total = await pool.query('SELECT COUNT(*)::int AS n FROM usdt_orders');
    const rows = await pool.query(
      `SELECT o.*, u.username
         FROM usdt_orders o
         JOIN users u ON u.id = o.user_id
        ORDER BY o.id DESC
        LIMIT $1 OFFSET $2`,
      [pageSize, offset]
    );
    res.json({ code: 0, data: { items: rows.rows, total: total.rows[0].n, page, pageSize } });
  } catch (err) {
    res.status(500).json({ code: 500, message: err.message });
  }
});

adminRouter.get('/telegram', (req, res) => {
  res.json({ code: 0, data: telegramBot.getStatus() });
});

module.exports = { teamRouter, adminRouter };
