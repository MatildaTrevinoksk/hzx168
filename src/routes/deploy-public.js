const express = require('express');
const {
  resolvePublicLink,
  renderEmbedPage,
  renderLandingPage,
  renderMessagePage,
} = require('../lib/deploy');

const router = express.Router();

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

module.exports = router;
