
'use strict';

const crypto = require('crypto');
const express = require('express');
const domainPool = require('../lib/domain-pool');
const jumpIntegration = require('../lib/jump-integration');

const router = express.Router();

function authorized(req) {
  const expected = String(process.env.POOL_CERT_SYNC_TOKEN || '');
  if (expected.length < 16) return false;
  const got = String(req.get('x-pool-cert-sync') || '');
  const left = Buffer.from(got);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

router.get('/', async (req, res) => {
  if (!authorized(req)) {
    res.status(404).json({ code: 404, message: '接口不存在' });
    return;
  }
  try {
    const list = await domainPool.listIssuedCerts();
    const builtHosts = await domainPool.listBuiltHosts();
    const apiHosts = await jumpIntegration.listApiHostsForCerts().catch(() => []);
    res.json({ code: 0, data: { list, builtHosts, apiHosts } });
  } catch (err) {
    console.error('[pool-certs]', err && err.message);
    res.status(500).json({ code: 500, message: '读取证书失败' });
  }
});

module.exports = router;

