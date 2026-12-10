'use strict';

/**
 * Install pool certificates on the visitor frontend (191.124.5.95).
 *
 * The API issues the certificate when a domain is stored. This script does not
 * apply for a new certificate. It downloads certificates that are already
 * issued and installs nginx listen 443 for them.
 *
 *   POOL_CERT_SYNC_URL=https://hzx188.cc \
 *   POOL_CERT_SYNC_TOKEN=... \
 *   node scripts/install-pool-certs.js
 *
 * Run it on the visitor machine, from cron or systemd, about once a minute.
 * Port 443 must be open. Port 80 must keep serving the visitor SPA, because
 * the 443 server proxies to 127.0.0.1:80. The script also installs a default
 * 443 server that rejects unknown names, so one domain's certificate is not
 * presented for every other name. Do not point this at hzx168.cc.
 */

const http = require('http');
const https = require('https');
const poolHttps = require('../src/lib/pool-https');

function fetchJson(url, token) {
  const target = new URL(url);
  const lib = target.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(target, {
      method: 'GET',
      headers: { 'X-Pool-Cert-Sync': token },
      timeout: 30000,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode !== 200) {
          reject(new Error('sync HTTP ' + res.statusCode + ' ' + raw.slice(0, 200)));
          return;
        }
        try {
          resolve(JSON.parse(raw));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('sync timeout')));
    req.end();
  });
}

async function main() {
  const base = String(process.env.POOL_CERT_SYNC_URL || '').replace(/\/$/, '');
  const token = String(process.env.POOL_CERT_SYNC_TOKEN || '');
  if (!base || token.length < 16) {
    throw new Error('需要 POOL_CERT_SYNC_URL 和至少 16 位的 POOL_CERT_SYNC_TOKEN');
  }
  const body = await fetchJson(base + '/api/internal/pool-certs', token);
  const list = (body && body.data && body.data.list) || [];
  const result = await poolHttps.applyIssuedCerts(list);
  console.log('[pool-certs] installed=' + (result.installed || 0) + ' offered=' + list.length);
}

main().catch((err) => {
  console.error('[pool-certs]', err && err.message);
  process.exit(1);
});
