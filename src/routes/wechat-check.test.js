
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const resultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hzx-wechat-check-'));
process.env.JWT_SECRET = process.env.JWT_SECRET || 'wechat-check-test-secret';
process.env.WECHAT_COPY_DETECT_URL = process.env.WECHAT_COPY_DETECT_URL || 'https://detect.example/check';
process.env.WECHAT_CHECK_RESULT_DIR = resultDir;

const jwt = require('jsonwebtoken');
const express = require('express');
const { pool } = require('../db/pool');
const wechatCheck = require('./wechat-check');

function tokenFor(id, role) {
  return jwt.sign(
    { typ: 'user', sub: id, username: role === 'super_admin' ? 'admin' : 'team', role },
    process.env.JWT_SECRET
  );
}

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function request(server, { method = 'GET', urlPath, token, body }) {
  const payload = body == null ? '' : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const { port } = server.address();
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: urlPath,
        headers: {
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
          ...(payload
            ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
            : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(raw);
          } catch (_) {}
          resolve({ status: res.statusCode, json, raw, headers: res.headers });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('admin wechat check reuses the batch detector and stays behind super_admin auth', async (t) => {
  const originalQuery = pool.query.bind(pool);
  const previousFetch = global.fetch;
  const calls = [];
  pool.query = async (sql, params) => {
    if (String(sql).includes('FROM users')) {
      const id = Number(params[0]);
      return {
        rows: [{
          id,
          username: id === 1 ? 'admin' : 'team',
          role: id === 1 ? 'super_admin' : 'user',
          status: 'enabled',
        }],
      };
    }
    return originalQuery(sql, params);
  };
  global.fetch = async (url) => {
    calls.push(String(url));
    const host = new URL(url).searchParams.get('url') || '';
    let status = '正常';
    if (host.includes('blocked')) status = '已停止访问该网页';
    else if (host.includes('caution')) status = '请谨慎访问';
    return {
      status: 200,
      headers: { get: () => '' },
      text: async () => JSON.stringify({ code: 0, status, action: status === '正常' ? 'normal' : 'block' }),
    };
  };
  t.after(() => {
    pool.query = originalQuery;
    global.fetch = previousFetch;
    fs.rmSync(resultDir, { recursive: true, force: true });
  });

  const app = express();
  app.use(express.json());
  app.use('/api/team/wechat-check', wechatCheck);
  // Same order as src/index.js: /api/admin is mounted first and must fall through.
  const adminParent = express.Router();
  adminParent.use((req, res, next) => next());
  app.use('/api/admin', adminParent);
  app.use(
    '/api/admin/wechat-check',
    wechatCheck.createWechatCheckRouter({
      role: 'super_admin',
      downloadBase: '/api/admin/wechat-check',
    })
  );
  const server = await listen(app);
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const anon = await request(server, {
    method: 'POST',
    urlPath: '/api/admin/wechat-check',
    body: { text: 'ok.example' },
  });
  assert.equal(anon.status, 401);

  const teamOnAdmin = await request(server, {
    method: 'POST',
    urlPath: '/api/admin/wechat-check',
    token: tokenFor(2, 'user'),
    body: { text: 'ok.example' },
  });
  assert.equal(teamOnAdmin.status, 403);
  assert.equal(calls.length, 0);

  const adminOnTeam = await request(server, {
    method: 'POST',
    urlPath: '/api/team/wechat-check',
    token: tokenFor(1, 'super_admin'),
    body: { text: 'ok.example' },
  });
  assert.equal(adminOnTeam.status, 403);

  const checked = await request(server, {
    method: 'POST',
    urlPath: '/api/admin/wechat-check',
    token: tokenFor(1, 'super_admin'),
    body: { domains: ['ok.example', 'caution.example', 'blocked.example', 'ok.example'] },
  });
  assert.equal(checked.status, 200);
  assert.equal(checked.json.code, 0);
  assert.equal(checked.json.data.total, 3);
  assert.equal(checked.json.data.safe, 1);
  assert.equal(checked.json.data.continue, 1);
  assert.equal(checked.json.data.blocked, 1);
  assert.equal(calls.length, 3);
  assert.equal(checked.json.data.items.map((item) => item.status).join(','), '正常,继续访问,停止访问');
  assert.match(checked.json.data.download.csv, /^\/api\/admin\/wechat-check\/[a-z0-9]+\/download\?format=csv$/i);

  const id = checked.json.data.id;
  const csv = await request(server, {
    method: 'GET',
    urlPath: `/api/admin/wechat-check/${id}/download?format=csv`,
    token: tokenFor(1, 'super_admin'),
  });
  assert.equal(csv.status, 200);
  assert.match(csv.raw, /ok\.example/);
  assert.match(String(csv.headers['content-type']), /text\/csv/);

  const otherUser = await request(server, {
    method: 'GET',
    urlPath: `/api/admin/wechat-check/${id}/download?format=txt`,
    token: tokenFor(2, 'user'),
  });
  assert.equal(otherUser.status, 403);

  const teamChecked = await request(server, {
    method: 'POST',
    urlPath: '/api/team/wechat-check',
    token: tokenFor(2, 'user'),
    body: { text: 'ok.example' },
  });
  assert.equal(teamChecked.status, 200);
  assert.match(teamChecked.json.data.download.txt, /^\/api\/team\/wechat-check\/[a-z0-9]+\/download\?format=txt$/i);
});

