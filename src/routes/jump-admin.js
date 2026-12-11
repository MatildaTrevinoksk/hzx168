'use strict';

const express = require('express');
const jump = require('../lib/jump-integration');

const router = express.Router();

function fail(res, err, fallback) {
  const status = err && Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  const message = (err && err.message) || fallback;
  if (status >= 500) console.error('[jump-admin]', err);
  res.status(status).json({ code: status, message: status >= 500 ? fallback : message });
}

router.get('/jump-integration', async (req, res) => {
  try {
    res.json({ code: 0, data: await jump.getDocs() });
  } catch (err) {
    fail(res, err, '读取接入文档失败');
  }
});

router.post('/jump-integration/regenerate-key', async (req, res) => {
  try {
    const apiKey = await jump.regenerateApiKey();
    const docs = await jump.getDocs();
    res.json({ code: 0, message: '密钥已更换', data: { ...docs, apiKey } });
  } catch (err) {
    fail(res, err, '更换密钥失败');
  }
});

router.get('/jump-integration/hosts', async (req, res) => {
  try {
    res.json({ code: 0, data: { list: await jump.listHosts() } });
  } catch (err) {
    fail(res, err, '读取部署链接失败');
  }
});

router.post('/jump-integration/hosts', async (req, res) => {
  try {
    const body = req.body || {};
    const item = await jump.addHost({
      baseUrl: body.baseUrl || body.url || body.link,
      remark: body.remark,
    });
    res.status(201).json({
      code: 0,
      message: item.usable ? '已入库，微信检测正常，可用于域名池' : '已入库，当前未通过微信未拦截检测，暂不分配给客服',
      data: item,
    });
  } catch (err) {
    fail(res, err, '入库失败');
  }
});

router.post('/jump-integration/hosts/:id/recheck', async (req, res) => {
  try {
    const item = await jump.recheckHost(req.params.id);
    res.json({
      code: 0,
      message: item.usable ? '检测正常，可用于域名池' : '检测完成，当前不可用于域名池',
      data: item,
    });
  } catch (err) {
    fail(res, err, '复检失败');
  }
});

router.patch('/jump-integration/hosts/:id/status', async (req, res) => {
  try {
    const enabled = req.body && req.body.enabled;
    const item = await jump.setHostStatus(req.params.id, enabled);
    res.json({ code: 0, message: enabled ? '已启用' : '已停用', data: item });
  } catch (err) {
    fail(res, err, '更新状态失败');
  }
});

router.delete('/jump-integration/hosts/:id', async (req, res) => {
  try {
    const data = await jump.removeHost(req.params.id);
    res.json({ code: 0, message: '已删除', data });
  } catch (err) {
    fail(res, err, '删除失败');
  }
});

module.exports = router;
