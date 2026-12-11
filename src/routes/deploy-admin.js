const express = require('express');
const {
  publicPlatform,
  listPlatforms,
  updatePlatform,
} = require('../lib/deploy');

const router = express.Router();

router.get('/deploy-platforms', async (req, res) => {
  try {
    const rows = await listPlatforms();
    res.json({
      code: 0,
      data: {
        list: rows.map((row) => ({ ...publicPlatform(row), appSecret: row.app_secret || '' })),
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '获取部署接口失败' });
  }
});

router.put('/deploy-platforms/:code', async (req, res) => {
  try {
    const result = await updatePlatform(req.params.code, {
      name: req.body && req.body.name,
      status: req.body && req.body.status,
      appSecret: req.body && req.body.appSecret,
    });
    if (result.error) return res.status(result.error).json({ code: result.error, message: result.message });
    res.json({ code: 0, message: '已保存', data: publicPlatform(result.row) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '保存部署接口失败' });
  }
});

module.exports = router;

