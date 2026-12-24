const express = require('express');
const { required, requireRole } = require('../middleware/auth');
const { listAccounts, listLinks } = require('../lib/deploy');

const router = express.Router();

router.get('/hosted-accounts', required, requireRole('agent'), async (req, res) => {
  try {
    const list = await listAccounts(req.teamId);
    res.json({ code: 0, data: { list } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '获取托管账号失败' });
  }
});

router.get('/deploy-links', required, requireRole('agent'), async (req, res) => {
  try {
    const list = await listLinks(req.teamId);
    res.json({ code: 0, data: { list } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '获取部署链接失败' });
  }
});

module.exports = router;
