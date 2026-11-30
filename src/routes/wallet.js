'use strict';

const express = require('express');
const { pool } = require('../db/pool');
const { required, requireRole } = require('../middleware/auth');
const balance = require('../lib/balance');
const usdt = require('../lib/usdt');

// ---------- 用户 ----------
const teamRouter = express.Router();
teamRouter.use(required, requireRole('user'));

/** 我的余额 */
teamRouter.get('/balance', async (req, res) => {
  try {
    const b = await balance.getBalance(req.user.id);
    res.json({ code: 0, data: { balance: b } });
  } catch (e) {
    res.status(500).json({ code: 500, message: e.message });
  }
});

/** 余额流水 */
teamRouter.get('/balance/logs', async (req, res) => {
  try {
    const r = await balance.listLogs(req.user.id, { page: req.query.page, pageSize: req.query.pageSize });
    res.json({ code: 0, data: r });
  } catch (e) {
    res.status(500).json({ code: 500, message: e.message });
  }
});

/** 充值配置 */
teamRouter.get('/usdt/settings', async (req, res) => {
  try {
    const s = await usdt.getSettings();
    res.json({ code: 0, data: { address: s.address, network: s.network, currency: s.currency, verified: s.verified } });
  } catch (e) {
    res.status(500).json({ code: 500, message: e.message });
  }
});

/** 创建充值单 */
teamRouter.post('/usdt/recharge', async (req, res) => {
  try {
    const amount = Number((req.body || {}).amount);
    if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ code: 400, message: '金额不合法' });
    if (amount > 100000) return res.status(400).json({ code: 400, message: '单笔金额过大' });
    const order = await usdt.createRecharge(req.user.id, amount);
    res.json({ code: 0, data: order });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

/** 我的充值单 */
teamRouter.get('/usdt/orders', async (req, res) => {
  try {
    const r = await usdt.listUserOrders(req.user.id, { page: req.query.page, pageSize: req.query.pageSize });
    res.json({ code: 0, data: r });
  } catch (e) {
    res.status(500).json({ code: 500, message: e.message });
  }
});

/** 提交 txid 认领 */
teamRouter.post('/usdt/claim', async (req, res) => {
  try {
    const { orderId, txid } = req.body || {};
    if (!txid) return res.status(400).json({ code: 400, message: '请填 txid' });
    const r = await usdt.claimByTxid(req.user.id, Number(orderId), String(txid).trim());
    res.json({ code: 0, data: r });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

// ---------- 超管 ----------
const adminRouter = express.Router();
adminRouter.use(required, requireRole('super_admin'));

adminRouter.get('/usdt/settings', async (req, res) => {
  try {
    res.json({ code: 0, data: await usdt.getSettings() });
  } catch (e) {
    res.status(500).json({ code: 500, message: e.message });
  }
});

adminRouter.put('/usdt/settings', async (req, res) => {
  try {
    const b = req.body || {};
    if (b.address !== undefined) {
      const a = String(b.address).trim();
      if (a && !usdt.isValidTronAddress(a)) {
        return res.status(400).json({ code: 400, message: 'TRON 地址校验失败，请核对' });
      }
      await usdt.setSetting('usdt_address', a);
      await usdt.setSetting('usdt_address_verified', 'confirmed');
    }
    if (b.network !== undefined) await usdt.setSetting('usdt_network', String(b.network));
    if (b.rate !== undefined) await usdt.setSetting('usdt_rate', String(b.rate));
    res.json({ code: 0, data: await usdt.getSettings() });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

adminRouter.get('/usdt/orders', async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Number(req.query.pageSize) || 20);
    const offset = (page - 1) * pageSize;
    const total = await pool.query('SELECT COUNT(*)::int AS n FROM usdt_orders');
    const rows = await pool.query(
      `SELECT o.*, u.username FROM usdt_orders o
       LEFT JOIN users u ON u.id = o.user_id
       ORDER BY o.id DESC LIMIT $1 OFFSET $2`,
      [pageSize, offset]
    );
    res.json({ code: 0, data: { items: rows.rows, total: total.rows[0].n, page, pageSize } });
  } catch (e) {
    res.status(500).json({ code: 500, message: e.message });
  }
});

/** 手动触发链上匹配 */
adminRouter.post('/usdt/match', async (req, res) => {
  try {
    const r = await usdt.autoMatch();
    res.json({ code: 0, data: r });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

/** 给用户加/减余额 */
adminRouter.post('/balance/:userId/adjust', async (req, res) => {
  try {
    const b = req.body || {};
    const r = await balance.changeBalance(Number(req.params.userId), {
      currency: b.currency || 'USDT',
      amount: Number(b.amount),
      kind: 'adjust',
      remark: String(b.remark || '管理员调整'),
    });
    res.json({ code: 0, data: r });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

/** 查某用户余额 */
adminRouter.get('/balance/:userId', async (req, res) => {
  try {
    const b = await balance.getBalance(Number(req.params.userId));
    res.json({ code: 0, data: { balance: b } });
  } catch (e) {
    res.status(500).json({ code: 500, message: e.message });
  }
});

module.exports = { teamRouter, adminRouter };
