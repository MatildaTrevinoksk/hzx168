const express = require('express');
const QRCode = require('qrcode');
const {
  getSessionByTicket,
  syncQwenSession,
  sessionPublicView,
  confirmSession,
  resolvePublicLink,
  renderBindPage,
  renderEmbedPage,
  renderLandingPage,
  renderMessagePage,
} = require('../lib/deploy');

const router = express.Router();

function wantsJson(req) {
  return req.query.format === 'json' || (req.headers.accept || '').includes('application/json');
}

async function qrImageFor(content) {
  if (!content) return '';
  try {
    return await QRCode.toDataURL(content, {
      width: 480,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#16332f', light: '#ffffff' },
    });
  } catch (_) {
    return '';
  }
}

router.get('/bind/:ticket', async (req, res) => {
  try {
    let row = await getSessionByTicket(req.params.ticket);
    if (!row) {
      if (wantsJson(req)) return res.status(404).json({ code: 404, message: '二维码无效或已过期' });
      return renderMessagePage(res, 404, '二维码无效', '二维码无效或已过期，请回到后台重新发起托管。');
    }

    // 真实扫码状态由千问平台驱动（轮询 + 二维码自动换新）
    row = (await syncQwenSession(row)) || row;
    const view = sessionPublicView(row);

    if (wantsJson(req)) {
      return res.json({
        code: 0,
        data: {
          platform: view.platform,
          platformName: view.platformName,
          status: view.status,
          qrContent: view.qrContent,
          qrImage: await qrImageFor(view.qrContent),
          accountName: view.accountName,
          expiresAt: view.expiresAt,
        },
      });
    }

    return renderBindPage(res, row);
  } catch (err) {
    console.error(err);
    if (wantsJson(req)) return res.status(500).json({ code: 500, message: '服务器错误' });
    return renderMessagePage(res, 500, '服务器错误', '请稍后重试。');
  }
});

// 兼容旧流程（豆包等人工确认场景）；千问真实扫码不需要走这里
router.post('/bind/:ticket', express.urlencoded({ extended: false }), async (req, res) => {
  try {
    const body = req.body || {};
    const result = await confirmSession(req.params.ticket, {
      accountName: body.accountName,
      displayName: body.displayName,
      accountId: body.accountId,
    });
    if (result.error) {
      if (wantsJson(req)) {
        return res.status(result.error).json({ code: result.error, message: result.message });
      }
      const row = await getSessionByTicket(req.params.ticket);
      if (!row) return renderMessagePage(res, 404, '二维码无效', result.message);
      return renderBindPage(res, row, result.message);
    }
    if (wantsJson(req)) {
      return res.json({
        code: 0,
        message: '托管成功',
        data: { status: 'confirmed', accountId: result.account && result.account.id },
      });
    }
    return renderBindPage(res, result.row);
  } catch (err) {
    console.error(err);
    if (wantsJson(req)) return res.status(500).json({ code: 500, message: '托管失败' });
    return renderMessagePage(res, 500, '服务器错误', '请稍后重试。');
  }
});

router.get('/go/:publicId', async (req, res) => {
  try {
    const result = await resolvePublicLink(req.params.publicId);
    if (result.error) {
      return renderMessagePage(res, result.error, '无法打开', result.message, { embeddable: true });
    }
    const row = result.row;
    // teaser：审核/预览阶段渲染正常落地页；live：切到全屏客服窗口
    if (row.render_mode === 'live') {
      return renderEmbedPage(res, row.chat_url, row.title || '在线客服');
    }
    return renderLandingPage(res, row);
  } catch (err) {
    console.error(err);
    renderMessagePage(res, 500, '服务器错误', '请稍后重试。', { embeddable: true });
  }
});

const manageRoutes = require('./deploy-manage');
router.use(manageRoutes);

module.exports = router;
