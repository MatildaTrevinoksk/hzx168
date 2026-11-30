const express = require('express');
const {
  publicSession,
  publicAccount,
  listPlatforms,
  grantedPlatformSet,
  listAccounts,
  getAccount,
  createQrSession,
  syncQwenSession,
  getSessionForTeam,
  cancelSession,
  updateAccount,
  deleteAccount,
  listDeployTargets,
  listLinks,
  createLink,
  updateLink,
  deleteLink,
  hasGrant,
  republishLink,
  bindNetlifySite,
} = require('../lib/deploy');

const juyu = require('../lib/juyu');

const router = express.Router();

function actor(req) {
  return { actorType: 'team', actorId: req.user.id };
}

router.get('/deploy-platforms', async (req, res) => {
  try {
    const granted = await grantedPlatformSet(req.teamId);
    const rows = await listPlatforms();
    res.json({
      code: 0,
      data: {
        list: rows
          .filter((row) => row.status === 'enabled' && granted.has(row.code))
          .map((row) => ({
            code: row.code,
            name: row.name,
            status: row.status,
          })),
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '获取接口权限失败' });
  }
});

router.get('/hosted-accounts', async (req, res) => {
  try {
    const list = await listAccounts(req.teamId);
    res.json({ code: 0, data: { list } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '获取托管账号失败' });
  }
});

router.post('/hosted-accounts/qr-sessions', async (req, res) => {
  const platform = req.body && req.body.platform;
  try {
    const result = await createQrSession(req.teamId, platform, actor(req));
    if (result.error) return res.status(result.error).json({ code: result.error, message: result.message });
    res.status(201).json({ code: 0, message: '请扫码托管', data: publicSession(result.row) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '创建扫码会话失败' });
  }
});

router.get('/hosted-accounts/qr-sessions/:id', async (req, res) => {
  try {
    const found = await getSessionForTeam(req.teamId, req.params.id);
    if (!found) return res.status(404).json({ code: 404, message: '扫码会话不存在' });
    const row = (await syncQwenSession(found)) || found;
    const data = publicSession(row);
    if (row.account_id) {
      const account = await getAccount(req.teamId, row.account_id);
      if (account) data.account = publicAccount(account, { granted: await hasGrant(req.teamId, account.platform) });
    }
    res.json({ code: 0, data });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '获取扫码状态失败' });
  }
});

router.delete('/hosted-accounts/qr-sessions/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ code: 400, message: '参数不正确' });
  try {
    const row = await cancelSession(req.teamId, id);
    if (!row) return res.status(404).json({ code: 404, message: '扫码会话不存在或已结束' });
    res.json({ code: 0, message: '已取消', data: publicSession(row) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '取消扫码失败' });
  }
});

router.patch('/hosted-accounts/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ code: 400, message: '参数不正确' });
  try {
    const result = await updateAccount(req.teamId, id, {
      displayName: req.body && req.body.displayName,
      status: req.body && req.body.status,
    });
    if (result.error) return res.status(result.error).json({ code: result.error, message: result.message });
    const granted = await hasGrant(req.teamId, result.row.platform);
    res.json({ code: 0, message: '已更新', data: publicAccount(result.row, { granted }) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '更新托管账号失败' });
  }
});

router.delete('/hosted-accounts/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ code: 400, message: '参数不正确' });
  try {
    const row = await deleteAccount(req.teamId, id);
    if (!row) return res.status(404).json({ code: 404, message: '托管账号不存在' });
    res.json({ code: 0, message: '已解绑' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '解绑失败' });
  }
});

router.get('/deploy-targets', async (req, res) => {
  try {
    const list = await listDeployTargets(req.teamId);
    res.json({ code: 0, data: { list } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '获取对话链接失败' });
  }
});

router.get('/domains/one-price', async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const keyword = String(req.query.keyword || '').trim().slice(0, 40);
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 50));
    const result = await juyu.listFiltered({ page, keyword, limit });
    res.json({ code: 0, data: result });
  } catch (err) {
    console.error('[juyu] search failed:', err && err.message);
    res.status(500).json({ code: 500, message: '查询失败：' + ((err && err.message) || '未知错误') });
  }
});

router.post('/domains/check', async (req, res) => {
  try {
    const list = Array.isArray(req.body && req.body.domains) ? req.body.domains : [];
    const domains = list.map((x) => String(x || '').toLowerCase().trim()).filter(Boolean).slice(0, 60);
    if (!domains.length) return res.status(400).json({ code: 400, message: '请提供域名列表' });
    const dc = require('../lib/domain-check');
    const result = await dc.checkMany(domains, 6);
    const out = {};
    for (const [d, v] of result.entries()) out[d] = v;
    res.json({ code: 0, data: { result: out } });
  } catch (err) {
    console.error('[domain-check] failed:', err && err.message);
    res.status(500).json({ code: 500, message: '检测失败：' + ((err && err.message) || '') });
  }
});

router.get('/domains/balance', async (req, res) => {
  try {
    const balance = await juyu.getBalance();
    res.json({ code: 0, data: { balance, recharge: juyu.RECHARGE } });
  } catch (err) {
    console.error('[juyu] balance failed:', err && err.message);
    res.status(500).json({ code: 500, message: '查询余额失败：' + ((err && err.message) || '') });
  }
});

router.get('/deploy-links', async (req, res) => {
  try {
    const list = await listLinks(req.teamId);
    res.json({ code: 0, data: { list } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '获取部署链接失败' });
  }
});

router.post('/deploy-links', async (req, res) => {
  try {
    const result = await createLink(req.teamId, req.body || {}, actor(req));
    if (result.error) return res.status(result.error).json({ code: result.error, message: result.message });
    res.status(201).json({ code: 0, message: '已部署', data: result.row });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '创建部署链接失败' });
  }
});

router.patch('/deploy-links/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ code: 400, message: '参数不正确' });
  try {
    const result = await updateLink(req.teamId, id, req.body || {});
    if (result.error) return res.status(result.error).json({ code: result.error, message: result.message });
    res.json({ code: 0, message: '已更新', data: result.row });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '更新部署链接失败' });
  }
});

router.post('/deploy-links/:id/bind-site', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ code: 400, message: '参数不正确' });
  try {
    const result = await bindNetlifySite(req.teamId, id, req.body && req.body.site);
    if (result.error) return res.status(result.error).json({ code: result.error, message: result.message });
    res.json({ code: 0, message: '已绑定站点', data: result.row });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '绑定站点失败' });
  }
});

router.post('/deploy-links/:id/republish', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ code: 400, message: '参数不正确' });
  const mode = req.body && req.body.mode === 'new' ? 'new' : 'reuse';
  try {
    const result = await republishLink(req.teamId, id, mode);
    if (result.error) return res.status(result.error).json({ code: result.error, message: result.message });
    res.json({ code: 0, message: '已开始重新部署', data: { mode } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '重新部署失败' });
  }
});

router.delete('/deploy-links/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ code: 400, message: '参数不正确' });
  try {
    const row = await deleteLink(req.teamId, id);
    if (!row) return res.status(404).json({ code: 404, message: '部署链接不存在' });
    res.json({ code: 0, message: '已删除' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '删除部署链接失败' });
  }
});

module.exports = router;
