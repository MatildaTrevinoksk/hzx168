const express = require('express');
const {
  getSessionByTicket,
  markSessionScanned,
  confirmSession,
  resolvePublicLink,
  renderBindPage,
  renderEmbedPage,
  renderMessagePage,
} = require('../lib/deploy');

const router = express.Router();

router.get('/bind/:ticket', async (req, res) => {
  try {
    const row = await getSessionByTicket(req.params.ticket);
    if (!row) return renderMessagePage(res, 404, '二维码无效', '二维码无效或已过期，请回到后台重新发起托管。');
    if (['pending'].includes(row.status)) {
      await markSessionScanned(req.params.ticket);
    }
    const session = (await getSessionByTicket(req.params.ticket)) || row;
    if (req.query.format === 'json' || (req.headers.accept || '').includes('application/json')) {
      return res.json({
        code: 0,
        data: {
          platform: session.platform,
          status: session.status,
          expiresAt: session.expires_at,
        },
      });
    }
    renderBindPage(res, session);
  } catch (err) {
    console.error(err);
    renderMessagePage(res, 500, '服务器错误', '请稍后重试。');
  }
});

router.post('/bind/:ticket', express.urlencoded({ extended: false }), async (req, res) => {
  try {
    const body = req.body || {};
    const result = await confirmSession(req.params.ticket, {
      accountName: body.accountName,
      displayName: body.displayName,
      accountId: body.accountId,
    });
    if (result.error) {
      if ((req.headers.accept || '').includes('application/json') || req.query.format === 'json') {
        return res.status(result.error).json({ code: result.error, message: result.message });
      }
      const row = await getSessionByTicket(req.params.ticket);
      if (!row) return renderMessagePage(res, 404, '二维码无效', result.message);
      return renderBindPage(res, row, result.message);
    }
    if ((req.headers.accept || '').includes('application/json') || req.query.format === 'json') {
      return res.json({ code: 0, message: '托管成功', data: { status: 'confirmed', accountId: result.account && result.account.id } });
    }
    renderBindPage(res, result.row);
  } catch (err) {
    console.error(err);
    if ((req.headers.accept || '').includes('application/json')) {
      return res.status(500).json({ code: 500, message: '托管失败' });
    }
    renderMessagePage(res, 500, '服务器错误', '请稍后重试。');
  }
});

router.get('/go/:publicId', async (req, res) => {
  try {
    const result = await resolvePublicLink(req.params.publicId);
    if (result.error) {
      return renderMessagePage(res, result.error, '无法打开', result.message, { embeddable: true });
    }
    renderEmbedPage(res, result.row.chat_url, result.row.title || '在线客服');
  } catch (err) {
    console.error(err);
    renderMessagePage(res, 500, '服务器错误', '请稍后重试。', { embeddable: true });
  }
});

module.exports = router;
