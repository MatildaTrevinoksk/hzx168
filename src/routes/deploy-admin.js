const express = require('express');
const {
  publicPlatform,
  publicGrant,
  listPlatforms,
  updatePlatform,
  listTeamGrants,
  replaceTeamGrants,
} = require('../lib/deploy');
const { pool } = require('../db/pool');

const router = express.Router();

router.get('/deploy-platforms', async (req, res) => {
  try {
    const rows = await listPlatforms();
    res.json({ code: 0, data: { list: rows.map((row) => publicPlatform(row, { includeSecret: true })) } });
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
      appId: req.body && (req.body.appId || req.body.app_id),
      appSecret: req.body && (req.body.appSecret || req.body.app_secret),
      extra: req.body && req.body.extra,
    });
    if (result.error) return res.status(result.error).json({ code: result.error, message: result.message });
    res.json({ code: 0, message: '已保存', data: publicPlatform(result.row, { includeSecret: true }) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '保存部署接口失败' });
  }
});

router.get('/users/:id/platform-grants', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ code: 400, message: '参数不正确' });
  try {
    const team = await pool.query(`SELECT id FROM users WHERE id = $1 AND role = 'user'`, [id]);
    if (!team.rows[0]) return res.status(404).json({ code: 404, message: '用户不存在' });
    const rows = await listTeamGrants(id);
    res.json({ code: 0, data: { list: rows.map(publicGrant), platforms: rows.map((row) => row.platform) } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '获取授权失败' });
  }
});

router.put('/users/:id/platform-grants', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ code: 400, message: '参数不正确' });
  const platforms = (req.body && (req.body.platforms || req.body.platformGrants)) || [];
  if (!Array.isArray(platforms)) return res.status(400).json({ code: 400, message: '参数不正确' });
  try {
    const result = await replaceTeamGrants(id, platforms, req.user && req.user.id);
    if (result.error) return res.status(result.error).json({ code: result.error, message: result.message });
    res.json({
      code: 0,
      message: '授权已更新',
      data: { list: result.rows.map(publicGrant), platforms: result.rows.map((row) => row.platform) },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '更新授权失败' });
  }
});

module.exports = router;
