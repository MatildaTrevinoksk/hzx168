const express = require('express');
const {
  hasGrant,
  listEntries,
  createEntry,
  updateEntry,
  deleteEntry,
  deleteEntries,
} = require('../lib/portal');
const { pool } = require('../db/pool');

const router = express.Router();

/** 入口部署概览。enabled 恒为 true：所有一级团队默认可创建入口。 */
router.get('/portal/overview', async (req, res) => {
  try {
    const enabled = await hasGrant(req.teamId);
    const team = await pool.query(
      `SELECT id, username, cs_nickname, chat_slug FROM users WHERE id = $1`,
      [req.teamId]
    );
    const agents = await pool.query(
      `SELECT id, name, cs_nickname, chat_slug, status FROM agents
        WHERE team_id = $1 AND chat_slug IS NOT NULL ORDER BY id`,
      [req.teamId]
    );
    const t = team.rows[0] || {};
    const targets = [];
    if (t.chat_slug) {
      targets.push({
        slug: t.chat_slug,
        name: t.cs_nickname || t.username || '团队客服',
        type: 'team',
      });
    }
    for (const a of agents.rows) {
      targets.push({
        slug: a.chat_slug,
        name: a.cs_nickname || a.name || a.chat_slug,
        type: 'agent',
        status: a.status,
      });
    }
    res.json({ code: 0, data: { enabled, targets } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '获取入口部署信息失败' });
  }
});

router.get('/portal/entries', async (req, res) => {
  try {
    const enabled = await hasGrant(req.teamId);
    if (!enabled) return res.json({ code: 0, data: { enabled: false, list: [] } });
    const list = await listEntries(req.teamId);
    res.json({ code: 0, data: { enabled: true, list } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '获取入口列表失败' });
  }
});

router.post('/portal/entries', async (req, res) => {
  try {
    const body = req.body || {};
    const result = await createEntry(req.teamId, {
      title: body.title,
      targetSlug: body.targetSlug,
      note: body.note,
      jumpUrl: body.jumpUrl,
    });
    if (result.error) return res.status(result.error).json({ code: result.error, message: result.message });
    res.status(201).json({ code: 0, message: '入口已创建', data: result.row });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '创建入口失败' });
  }
});

router.patch('/portal/entries/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ code: 400, message: '参数不正确' });
  try {
    const result = await updateEntry(req.teamId, id, req.body || {});
    if (result.error) return res.status(result.error).json({ code: result.error, message: result.message });
    res.json({ code: 0, message: '已保存', data: result.row });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '保存失败' });
  }
});

router.delete('/portal/entries', async (req, res) => {
  try {
    const ids = (req.body && req.body.ids) || [];
    const n = await deleteEntries(req.teamId, ids);
    res.json({ code: 0, message: `已删除 ${n} 条`, data: { deleted: n } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '批量删除失败' });
  }
});

router.delete('/portal/entries/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ code: 400, message: '参数不正确' });
  try {
    const row = await deleteEntry(req.teamId, id);
    if (!row) return res.status(404).json({ code: 404, message: '入口不存在' });
    res.json({ code: 0, message: '已删除' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ code: 500, message: '删除失败' });
  }
});

module.exports = router;

