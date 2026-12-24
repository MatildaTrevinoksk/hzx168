'use strict';

const express = require('express');
const domainPool = require('../lib/domain-pool');
const { invalidateOwnEntryCache } = require('../lib/cs');

const router = express.Router();

function fail(res, err, fallback) {
  const status = err && Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  const message = (err && err.message) || fallback;
  if (status >= 500) console.error('[domain-pool]', message);
  res.status(status).json({ code: status, message: status >= 500 ? fallback : message });
}

router.get('/domain-pool/settings', async (req, res) => {
  try {
    res.json({ code: 0, data: await domainPool.publicSettings() });
  } catch (err) {
    fail(res, err, '读取设置失败');
  }
});

router.put('/domain-pool/settings', async (req, res) => {
  try {
    const body = req.body || {};
    const before = await domainPool.getVisitorIp();
    const data = await domainPool.saveSettings({
      token: typeof body.token === 'string' ? body.token : undefined,
      clearToken: body.clearToken === true,
      visitorIp: typeof body.visitorIp === 'string' ? body.visitorIp : undefined,
    });
    if (data.visitorIp && data.visitorIp !== before.ip) {
      const applied = await domainPool.applyVisitorIp(data.visitorIp);
      data.dnsUpdated = applied.updated;
      data.dnsFailed = applied.failed;
    }
    res.json({ code: 0, message: '已保存', data });
  } catch (err) {
    fail(res, err, '保存设置失败');
  }
});

router.get('/domain-pool/zones', async (req, res) => {
  try {
    const zones = await domainPool.listZones();
    res.json({ code: 0, data: { list: zones } });
  } catch (err) {
    fail(res, err, '拉取 Cloudflare 域名失败');
  }
});

router.get('/domain-pool', async (req, res) => {
  try {
    const list = await domainPool.listPool();
    res.json({ code: 0, data: { list } });
  } catch (err) {
    fail(res, err, '读取域名池失败');
  }
});

router.post('/domain-pool/import', async (req, res) => {
  try {
    const body = req.body || {};
    let zones = Array.isArray(body.zones) ? body.zones : [];
    if (!zones.length && body.id && body.name) zones = [{ id: body.id, name: body.name }];
    if (!zones.length) return res.status(400).json({ code: 400, message: '请选择要导入的域名' });
    if (zones.length > 50) return res.status(400).json({ code: 400, message: '一次最多导入 50 个域名' });
    const results = await domainPool.importZones(zones);
    invalidateOwnEntryCache();
    res.json({ code: 0, message: '导入已完成', data: { results } });
  } catch (err) {
    fail(res, err, '导入失败');
  }
});

router.post('/domain-pool/:id/recheck', async (req, res) => {
  try {
    const result = await domainPool.recheck(req.params.id);
    invalidateOwnEntryCache();
    if (!result.ok) return res.status(400).json({ code: 400, message: result.message || '复检失败', data: result });
    res.json({ code: 0, message: result.item && result.item.usable ? '检测正常，已入库' : '复检完成，未入库', data: result });
  } catch (err) {
    fail(res, err, '复检失败');
  }
});

router.post('/domain-pool/remove', async (req, res) => {
  try {
    const ids = req.body && req.body.ids;
    if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ code: 400, message: '请选择要删除的域名' });
    const results = await domainPool.removeDomains(ids);
    invalidateOwnEntryCache();
    const failed = results.filter((item) => !item.ok);
    res.json({
      code: 0,
      message: failed.length ? '部分域名未删除' : '已删除',
      data: { results },
    });
  } catch (err) {
    fail(res, err, '删除失败');
  }
});

router.delete('/domain-pool/:id', async (req, res) => {
  try {
    const results = await domainPool.removeDomains([req.params.id]);
    invalidateOwnEntryCache();
    const result = results[0];
    if (!result || !result.ok) {
      return res.status(400).json({ code: 400, message: (result && result.message) || '删除失败', data: result || null });
    }
    res.json({ code: 0, message: '已删除', data: result });
  } catch (err) {
    fail(res, err, '删除失败');
  }
});


router.post('/domain-pool/remove-continue', async (req, res) => {
  try {
    const data = await domainPool.removeContinueDomains();
    invalidateOwnEntryCache();
    res.json({
      code: 0,
      message: data.removedCount ? `已删除 ${data.removedCount} 个继续访问域名` : '当前没有继续访问域名',
      data,
    });
  } catch (err) {
    fail(res, err, '删除继续访问域名失败');
  }
});

router.post('/domain-pool/sync-expiry', async (req, res) => {
  try {
    const onlyMissing = !!(req.body && req.body.onlyMissing);
    const data = await domainPool.syncExpiryDates({ onlyMissing });
    res.json({
      code: 0,
      message: `已同步 ${data.updated}/${data.total} 个域名到期时间`,
      data,
    });
  } catch (err) {
    fail(res, err, '同步到期时间失败');
  }
});

router.post('/domain-pool/cleanup-expired', async (req, res) => {
  try {
    const data = await domainPool.cleanupExpiredDomains({ force: true });
    invalidateOwnEntryCache();
    res.json({
      code: 0,
      message: data.removedCount ? `已删除 ${data.removedCount} 个到期域名` : '当前没有已到期域名',
      data,
    });
  } catch (err) {
    fail(res, err, '清理到期域名失败');
  }
});

module.exports = router;


