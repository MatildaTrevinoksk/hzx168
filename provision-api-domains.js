'use strict';
require('dotenv').config();
const jump = require('./src/lib/jump-integration');
const domainPool = require('./src/lib/domain-pool');
const poolHttps = require('./src/lib/pool-https');
const https = require('https');
const tls = require('tls');

jump.setTokenReader(async () => domainPool.getCloudflareToken());

function probe(host) {
  return new Promise((resolve) => {
    const socket = tls.connect({ host: '191.124.5.95', port: 443, servername: host, timeout: 8000 }, () => {
      const cert = socket.getPeerCertificate();
      const ok = socket.authorized === true;
      socket.end();
      resolve({ ok, subject: cert && (cert.subjectaltname || cert.subject), error: ok ? '' : String(socket.authorizationError || '') });
    });
    socket.on('error', (err) => resolve({ ok: false, error: String(err.message || err) }));
    socket.on('timeout', () => { socket.destroy(); resolve({ ok: false, error: 'timeout' }); });
  });
}

(async () => {
  await jump.ensureSchema();
  const dns = await jump.provisionApiDns();
  console.log(JSON.stringify({ dns }, null, 2));
  const apis = await jump.listApiHosts();
  console.log(JSON.stringify({ apiHosts: apis.map((x) => ({ host: x.apiHost, apex: x.apex, httpsReady: x.httpsReady, wechat: x.wechatState })) }, null, 2));
  const codes = await jump.listAgentCodes();
  console.log(JSON.stringify({ agentCodes: codes }, null, 2));
  // initial wechat check
  const checked = await jump.recheckAllApiDomains();
  console.log(JSON.stringify({ wechat: checked.map((x) => ({ host: x.apiHost, state: x.wechatState, status: x.wechatStatus })) }, null, 2));
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
