'use strict';

const express = require('express');
const { required, requireRole } = require('../middleware/auth');
const site = require('../lib/site');

const teamRouter = express.Router();
teamRouter.use(required, requireRole('user'));

teamRouter.get('/', async (req, res) => {
  try {
    res.json({ code: 0, data: { items: await site.listByUser(req.user.id) } });
  } catch (e) {
    res.status(500).json({ code: 500, message: e.message });
  }
});

teamRouter.post('/:id/bind', async (req, res) => {
  try {
    const r = await site.bindAgent(Number(req.params.id), req.user.id, (req.body || {}).agentId);
    res.json({ code: 0, data: r });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

teamRouter.post('/:id/build', async (req, res) => {
  try {
    const r = await site.build(Number(req.params.id), req.user.id);
    res.json({ code: 0, data: r });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

teamRouter.post('/batch-delete', async (req, res) => {
  try {
    const r = await site.batchDestroy((req.body || {}).ids || [], req.user.id);
    res.json({ code: 0, data: r });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

teamRouter.post('/:id/rebuild', async (req, res) => {
  try {
    const r = await site.provision(Number(req.params.id));
    res.json({ code: 0, data: r });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

teamRouter.delete('/:id', async (req, res) => {
  try {
    await site.destroy(Number(req.params.id));
    res.json({ code: 0, data: { ok: true } });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

const adminRouter = express.Router();
adminRouter.use(required, requireRole('super_admin'));

adminRouter.get('/', async (req, res) => {
  try {
    res.json({ code: 0, data: { items: await site.listAll() } });
  } catch (e) {
    res.status(500).json({ code: 500, message: e.message });
  }
});

adminRouter.post('/:id/rebuild', async (req, res) => {
  try {
    const r = await site.provision(Number(req.params.id));
    res.json({ code: 0, data: r });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

adminRouter.delete('/:id', async (req, res) => {
  try {
    await site.destroy(Number(req.params.id));
    res.json({ code: 0, data: { ok: true } });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

module.exports = { teamRouter, adminRouter };
