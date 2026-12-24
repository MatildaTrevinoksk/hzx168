'use strict';

const express = require('express');
const { required, requireRole } = require('../middleware/auth');
const { requirePaidPlan } = require('../lib/plan');
const { pool } = require('../db/pool');
const site = require('../lib/site');
const wechatBlock = require('../lib/wechat-block');

const teamRouter = express.Router();
teamRouter.use(required, requireRole('user'), requirePaidPlan);

teamRouter.get('/', async (req, res) => {
  try {
    const items = (await site.listByUser(req.user.id)).map(wechatBlock.enrichSiteRow);
    res.json({ code: 0, data: { items } });
  } catch (e) {
    res.status(500).json({ code: 500, message: e.message });
  }
});


/** 团队：一键检测当前「我的站点」。不自动改状态、不自动删除；继续访问/停止访问放在 alerts 里，由前端弹窗让用户确认删除或稍后处理。 */
teamRouter.post('/check-wechat', async (req, res) => {
  try {
    const out = await wechatBlock.checkSitesByUser(req.user.id);
    res.json({
      code: 0,
      message: out.message,
      data: {
        checked: out.checked,
        blocked: out.blocked,
        stop: out.blocked,
        continue: out.continue,
        safe: out.safe,
        unknown: out.unknown,
        abandoned: 0,
        alreadyBlocked: out.alreadyBlocked,
        errors: out.errors,
        message: out.message,
        items: out.items,
        alerts: out.alerts || [],
      },
    });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

teamRouter.post('/:id/bind', async (req, res) => {
  try {
    const r = await site.bindAgent(Number(req.params.id), req.user.id, (req.body || {}).agentId);
    if (r && r.site) r.site = wechatBlock.enrichSiteRow(r.site);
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
    const cur = await site.listByUser(req.user.id);
    const row = cur.find((x) => Number(x.id) === Number(req.params.id));
    if (!row) return res.status(404).json({ code: 404, message: '站点不存在' });
    site.assertNotWechatBlocked(row, '建站或重建');
    const r = await site.provision(Number(req.params.id));
    res.json({ code: 0, data: r });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

/** 团队：对某个我的站点做一次检测。不自动删除；若为继续访问/停止访问，返回 alert 供前端弹窗。 */
teamRouter.post('/:id/check-wechat', async (req, res) => {
  try {
    const owned = await site.listByUser(req.user.id);
    const row = owned.find((x) => Number(x.id) === Number(req.params.id));
    if (!row) return res.status(404).json({ code: 404, message: '站点不存在' });
    const out = await wechatBlock.checkSiteById(Number(req.params.id), { autoAbandon: false });
    const result = out.result || {};
    const alert = wechatBlock.buildSiteAlert(out.site || row, result);
    res.json({
      code: 0,
      data: {
        result: {
          ...result,
          status: wechatBlock.statusText(result.state),
        },
        alert,
        abandoned: false,
        site: wechatBlock.enrichSiteRow(out.site),
      },
    });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

teamRouter.delete('/:id', async (req, res) => {
  try {
    const owned = await site.listByUser(req.user.id);
    const row = owned.find((x) => Number(x.id) === Number(req.params.id));
    if (!row) return res.status(404).json({ code: 404, message: '站点不存在' });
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
    const items = (await site.listAll()).map(wechatBlock.enrichSiteRow);
    res.json({ code: 0, data: { items } });
  } catch (e) {
    res.status(500).json({ code: 500, message: e.message });
  }
});

adminRouter.post('/:id/rebuild', async (req, res) => {
  try {
    const r0 = await pool.query('SELECT * FROM user_sites WHERE id = $1', [Number(req.params.id)]);
    if (!r0.rows[0]) return res.status(404).json({ code: 404, message: '站点不存在' });
    site.assertNotWechatBlocked(r0.rows[0], '建站或重建');
    const r = await site.provision(Number(req.params.id));
    res.json({ code: 0, data: r });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

adminRouter.post('/:id/check-wechat', async (req, res) => {
  try {
    const out = await wechatBlock.checkSiteById(Number(req.params.id), { autoAbandon: true });
    res.json({
      code: 0,
      data: {
        result: out.result,
        abandoned: !!out.abandoned,
        site: wechatBlock.enrichSiteRow(out.site),
      },
    });
  } catch (e) {
    res.status(400).json({ code: 400, message: e.message });
  }
});

/** 超管：按域名探测（可选 autoAbandon=true 时同步废弃匹配站点） */
adminRouter.post('/check-wechat-domain', async (req, res) => {
  try {
    const domain = (req.body || {}).domain;
    const autoAbandon = !!(req.body || {}).autoAbandon;
    const out = await wechatBlock.checkDomainOnly(domain, { autoAbandon });
    res.json({
      code: 0,
      data: {
        result: out.result,
        abandoned: !!out.abandoned,
        sites: (out.sites || []).map(wechatBlock.enrichSiteRow),
      },
    });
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
