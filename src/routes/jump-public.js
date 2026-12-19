'use strict';

const express = require('express');
const jump = require('../lib/jump-integration');

const router = express.Router();

function fail(res, err, fallback) {
  const status = err && Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  const message = (err && err.message) || fallback;
  if (status >= 500) console.error('[jump]', err);
  res.status(status).json({ code: status, message: status >= 500 ? fallback : message });
}

router.get('/resolve', async (req, res) => {
  try {
    const key = req.query.key || req.headers['x-jump-key'] || '';
    await jump.assertApiKey(key);
    const result = await jump.resolveTarget(req.query.url);
    if (String(req.query.redirect || '') === '1') {
      return res.redirect(302, result.target);
    }
    res.json({
      code: 0,
      data: {
        target: result.target,
        agentId: result.agentId,
      },
    });
  } catch (err) {
    fail(res, err, '解析失败');
  }
});

router.post('/resolve', async (req, res) => {
  try {
    const body = req.body || {};
    const key = body.key || req.query.key || req.headers['x-jump-key'] || '';
    await jump.assertApiKey(key);
    const result = await jump.resolveTarget(body.url || req.query.url);
    res.json({
      code: 0,
      data: {
        target: result.target,
        agentId: result.agentId,
      },
    });
  } catch (err) {
    fail(res, err, '解析失败');
  }
});

module.exports = router;
