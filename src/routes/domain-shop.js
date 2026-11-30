'use strict';

const express = require('express');
const shop = require('../lib/domain-shop');
const { required, requireRole } = require('../middleware/auth');

// ---------- 超管 ----------
const adminRouter = express.Router();
adminRouter.use(required, requireRole('super_admin'));

adminRouter.get('/products', async (req, res) => {
  try {
    const data = await shop.listProducts({
      status: req.query.status,
      q: req.query.q,
      page: req.query.page,
      pageSize: req.query.pageSize,
    });
    res.json({ code: 0, data });
  } catch (e) {
    res.status(500).json({ code: 500, message: e.message });
  }
});

adminRouter.post('/products', async (req, res) => {
  try {
    const row = await shop.createProduct(req.body || {});
    res.json({ code: 0, data: row });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

adminRouter.post('/products/import', async (req, res) => {
  try {
    const b = req.body || {};
    const result = await shop.importProducts(b.text, { checkDns: b.checkDns !== false });
    res.json({ code: 0, data: result });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

adminRouter.put('/products/:id', async (req, res) => {
  try {
    const row = await shop.updateProduct(Number(req.params.id), req.body || {});
    res.json({ code: 0, data: row });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

adminRouter.delete('/products/:id', async (req, res) => {
  try {
    await shop.deleteProduct(Number(req.params.id));
    res.json({ code: 0, data: { ok: true } });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

adminRouter.post('/products/batch-price', async (req, res) => {
  try {
    const b = req.body || {};
    const r = await shop.batchSetPrice({ ids: b.ids, price: b.price, percent: b.percent });
    res.json({ code: 0, data: r });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

adminRouter.post('/products/refresh-resolve', async (req, res) => {
  try {
    const b = req.body || {};
    const r = await shop.refreshResolve(b.ids || []);
    res.json({ code: 0, data: r });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

adminRouter.post('/products/batch-delete', async (req, res) => {
  try {
    const r = await shop.batchDelete((req.body || {}).ids || []);
    res.json({ code: 0, data: r });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

adminRouter.get('/orders', async (req, res) => {
  try {
    const data = await shop.listOrders({
      status: req.query.status,
      q: req.query.q,
      page: req.query.page,
      pageSize: req.query.pageSize,
    });
    res.json({ code: 0, data });
  } catch (e) {
    res.status(500).json({ code: 500, message: e.message });
  }
});

adminRouter.put('/orders/:id', async (req, res) => {
  try {
    const row = await shop.updateOrderStatus(Number(req.params.id), (req.body || {}).status);
    res.json({ code: 0, data: row });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

// ---------- 用户 ----------
const teamRouter = express.Router();
teamRouter.use(required, requireRole('user'));

teamRouter.get('/overview', async (req, res) => {
  try {
    const data = await shop.shopOverview();
    res.json({ code: 0, data });
  } catch (e) {
    res.status(500).json({ code: 500, message: e.message });
  }
});

teamRouter.get('/agents', async (req, res) => {
  try {
    const user = req.user || {};
    const items = await shop.listTeamAgents(user.id);
    res.json({ code: 0, data: { items } });
  } catch (e) {
    res.status(500).json({ code: 500, message: e.message });
  }
});

teamRouter.get('/products', async (req, res) => {
  try {
    const data = await shop.listProducts({
      q: req.query.q,
      page: req.query.page,
      pageSize: req.query.pageSize,
      onlyOnSale: true,
    });
    res.json({ code: 0, data });
  } catch (e) {
    res.status(500).json({ code: 500, message: e.message });
  }
});

teamRouter.post('/orders', async (req, res) => {
  try {
    const user = req.user || {};
    const { productId, contact, remark, agentId } = req.body || {};
    const r = await shop.createOrder({
      buyerId: user.id,
      buyerUsername: user.username,
      productId: Number(productId),
      contact,
      remark,
      agentId,
    });
    res.json({ code: 0, data: r });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

teamRouter.post('/orders/batch', async (req, res) => {
  try {
    const user = req.user || {};
    const b = req.body || {};
    const r = await shop.createOrderBatch({
      buyerId: user.id,
      buyerUsername: user.username,
      items: b.items || [],
      contact: b.contact,
      remark: b.remark,
      siteMode: b.siteMode,
      agentId: b.agentId,
    });
    res.json({ code: 0, data: r });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

teamRouter.get('/orders', async (req, res) => {
  try {
    const user = req.user || {};
    const data = await shop.listOrders({
      buyerId: user.id,
      page: req.query.page,
      pageSize: req.query.pageSize,
    });
    res.json({ code: 0, data });
  } catch (e) {
    res.status(500).json({ code: 500, message: e.message });
  }
});

module.exports = { adminRouter, teamRouter };
