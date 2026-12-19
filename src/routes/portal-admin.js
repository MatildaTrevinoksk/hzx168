/**
 * 已下线：入口部署不再按团队授权，本路由不再挂到 /api/admin。
 * team_portal_grants 表和这里的读写都保留，只是访问控制不再调用。
 */
const express = require('express');
const { publicGrant, listTeamsWithGrant, setGrant, listEntriesWithCount } = require('../lib/portal');

const router = express.Router();

router.get('/portal/teams', async (req, res) => {
  try {
    const keyword = typeof req.query.keyword === 'string' ? req.query.keyword.trim() : '';
    const list = await listTeamsWithGrant(keyword);
    const counts = await listEntriesWithCount(list.map((t) => t.id));
    res.json({
      code: 0,
      data: {
        list: list.map((t) => ({ ...t, entryCount: counts.get(t.id) || 0 })),
        enabledCount: list.filter((t) => t.portalEnabled).length,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '获取团队列表失败' });
  }
});

router.put('/portal/teams/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ code: 400, message: '参数不正确' });
  const enabled = Boolean(req.body && req.body.enabled);
  try {
    const result = await setGrant(id, enabled, req.user && req.user.id);
    if (result.error) return res.status(result.error).json({ code: result.error, message: result.message });
    res.json({
      code: 0,
      message: enabled ? '已开通入口部署权限' : '已关闭入口部署权限',
      data: publicGrant(result.row),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '更新权限失败' });
  }
});

module.exports = router;

