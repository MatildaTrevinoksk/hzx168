
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { required, requireRole } = require('../middleware/auth');
const wechatBlock = require('../lib/wechat-block');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const name = String((file && file.originalname) || '').toLowerCase();
    const mime = String((file && file.mimetype) || '');
    if (name.endsWith('.txt') || mime === 'text/plain' || mime === 'application/octet-stream' || mime === '') {
      return cb(null, true);
    }
    cb(new Error('请上传 txt 文件'));
  },
});

const RESULT_DIR = process.env.WECHAT_CHECK_RESULT_DIR || '/var/tmp/huazhixiao-wechat-check';
const MAX_DOMAINS = Number(process.env.WECHAT_CHECK_MAX_DOMAINS || 5000);
const CONCURRENCY = 100;
const TTL_MS = 2 * 60 * 60 * 1000;

function saveJob(userId, payload) {
  const id = Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
  const dir = path.join(RESULT_DIR, String(userId));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ ...payload, createdAt: Date.now() }));
  return id;
}

function loadJob(userId, id) {
  if (!/^[a-z0-9]+$/i.test(String(id || ''))) return null;
  const file = path.join(RESULT_DIR, String(userId), id + '.json');
  if (!fs.existsSync(file)) return null;
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Date.now() - Number(j.createdAt || 0) > TTL_MS) {
      try {
        fs.unlinkSync(file);
      } catch (_) {}
      return null;
    }
    return j;
  } catch (_) {
    return null;
  }
}

function csvEscape(v) {
  const s = String(v || '');
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function toCsv(items) {
  const header = '域名,状态,微信原文';
  const lines = (items || []).map((it) => [it.domain, it.status, it.copy].map(csvEscape).join(','));
  return '\ufeff' + [header, ...lines].join('\n') + '\n';
}

function toTxt(items) {
  return ['域名\t状态\t微信原文']
    .concat((items || []).map((it) => `${it.domain}\t${it.status}\t${it.copy || ''}`))
    .join('\n') + '\n';
}

async function runCheck(text) {
  const domains = wechatBlock.parseDomainList(text);
  if (!domains.length) {
    const err = new Error('请输入或上传要检测的域名');
    err.status = 400;
    throw err;
  }
  if (domains.length > MAX_DOMAINS) {
    const err = new Error(`单次最多检测 ${MAX_DOMAINS} 个域名`);
    err.status = 400;
    throw err;
  }
  return wechatBlock.checkDomains(domains, { concurrency: CONCURRENCY });
}

function createWechatCheckRouter({ role, downloadBase }) {
  const router = express.Router();
  router.use(required, requireRole(role));
  router.use((req, res, next) => {
    req.setTimeout(10 * 60 * 1000);
    res.setTimeout(10 * 60 * 1000);
    next();
  });

  async function respondCheck(req, res, text) {
    const out = await runCheck(text);
    const id = saveJob(req.user.id, out);
    res.json({
      code: 0,
      message: out.message,
      data: {
        id,
        total: out.total,
        safe: out.safe,
        continue: out.continue,
        blocked: out.blocked,
        stop: out.stop,
        unknown: out.unknown,
        message: out.message,
        items: out.items,
        download: {
          csv: `${downloadBase}/${id}/download?format=csv`,
          txt: `${downloadBase}/${id}/download?format=txt`,
        },
      },
    });
  }

  router.post('/', async (req, res) => {
    try {
      const body = req.body || {};
      const text = body.text || (Array.isArray(body.domains) ? body.domains.join('\n') : '');
      await respondCheck(req, res, text);
    } catch (e) {
      res.status(e.status || 400).json({ code: e.status || 400, message: e.message });
    }
  });

  router.post('/upload', (req, res, next) => {
    upload.single('file')(req, res, (err) => {
      if (err) return res.status(400).json({ code: 400, message: err.message || '上传失败' });
      next();
    });
  }, async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ code: 400, message: '请上传 txt 文件' });
      await respondCheck(req, res, req.file.buffer.toString('utf8'));
    } catch (e) {
      res.status(e.status || 400).json({ code: e.status || 400, message: e.message });
    }
  });

  router.get('/:id/download', (req, res) => {
    const job = loadJob(req.user.id, req.params.id);
    if (!job) return res.status(404).json({ code: 404, message: '检测结果不存在或已过期，请重新检测' });
    const format = String(req.query.format || 'csv').toLowerCase();
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
    if (format === 'txt') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="wechat-check-${stamp}.txt"`);
      return res.send(toTxt(job.items));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="wechat-check-${stamp}.csv"`);
    return res.send(toCsv(job.items));
  });

  return router;
}

const teamRouter = createWechatCheckRouter({
  role: 'user',
  downloadBase: '/api/team/wechat-check',
});

module.exports = teamRouter;
module.exports.createWechatCheckRouter = createWechatCheckRouter;

