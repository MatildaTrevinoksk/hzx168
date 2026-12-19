
'use strict';

/**
 * Install pool certificates on the visitor frontend (191.124.5.95).
 *
 * Already-built sites get an exact certificate with certbot HTTP-01 webroot,
 * the same method as the old hzx168 sites: certonly --webroot -w /var/www/acme
 * -d {hostname}. That runs here, on the visitor, because port 80 serves the
 * challenge from /var/www/acme. Wildcard DNS-01 certificates are only installed
 * from what the API has already issued; this script does not create TXT records.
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
  const data = (body && body.data) || {};
  const list = data.list || [];
  const builtHosts = data.builtHosts || [];
  const apiHosts = (data.apiHosts || []).map((h) => String(h || '').trim().toLowerCase()).filter(Boolean);
  const apiSet = new Set(apiHosts);
  const result = await poolHttps.applyIssuedCerts(list, { reload: false });
  let exact = 0;
  let jumpOnly = 0;
  const hosts = [];
  for (const host of builtHosts) {
    const name = String(host || '').trim().toLowerCase();
    if (name && !hosts.includes(name)) hosts.push(name);
  }
  for (const host of apiHosts) {
    if (host && !hosts.includes(host)) hosts.push(host);
  }
  for (const host of hosts) {
    try {
      const issued = await poolHttps.issueHttp01(host, {
        webroot: process.env.POOL_ACME_WEBROOT || '/var/www/acme',
        email: process.env.POOL_ACME_EMAIL || 'admin@hzx188.cc',
      });
      if (!issued.ok) continue;
      if (apiSet.has(String(issued.host || host).toLowerCase())) {
        const written = poolHttps.writeJumpOnlyHostConf(issued);
        if (written && written.ok) jumpOnly += 1;
      } else {
        const written = poolHttps.writeExactHostConf(issued);
        if (written && written.ok) exact += 1;
      }
    } catch (err) {
      console.error('[pool-certs] http-01', host, err && err.message);
    }
  }
  await poolHttps.reloadNginx();
  console.log(
    '[pool-certs] wildcard=' + (result.installed || 0)
    + ' exact=' + exact
    + ' jumpOnly=' + jumpOnly
    + ' built=' + builtHosts.length
    + ' api=' + apiHosts.length
  );
}

main().catch((err) => {
  console.error('[pool-certs]', err && err.message);
  process.exit(1);
});

