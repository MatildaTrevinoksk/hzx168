require('dotenv').config();
// server IPv6 unreachable: disable address family autoselection so api.telegram.org connects over IPv4
try { require('net').setDefaultAutoSelectFamily(false); } catch (_) {}
const http = require('http');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const authRoutes = require('./routes/auth');
const adminRoutes = require('./routes/admin');
const teamRoutes = require('./routes/team');
const agentRoutes = require('./routes/agent');
const csRoutes = require('./routes/cs');
const deployPublicRoutes = require('./routes/deploy-public');
const { migrate } = require('./db/migrate');
const { initGeo } = require('./lib/geo');
const { attachWs } = require('./ws');
const wechatBlock = require('./lib/wechat-block');
const domainPool = require('./lib/domain-pool');
const jumpIntegration = require('./lib/jump-integration');
const jumpPublicRoutes = require('./routes/jump-public');
const poolCertSync = require('./routes/pool-cert-sync');
const planRoutes = require('./routes/plan');
const walletRoutes = require('./routes/wallet');
const usdt = require('./lib/usdt');
const telegramBot = require('./lib/telegram-bot');

const app = express();
app.disable('x-powered-by');
app.use(helmet());
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '2mb' }));

jumpIntegration.setTokenReader(async () => {
  const token = await domainPool.getCloudflareToken();
  if (!token) throw new Error('Cloudflare Token 未配置');
  return token;
});

app.get('/api/health', (req, res) => {
  res.json({ code: 0, message: 'ok', name: 'air管理系统' });
});

app.use(async (req, res, next) => {
  try {
    const host = String(req.hostname || req.headers.host || '')
      .trim()
      .toLowerCase()
      .replace(/:\d+$/, '');
    if (!(await jumpIntegration.isApiHost(host))) return next();
    const path = String(req.path || '');
    const m = path.match(/^\/api(?:\/([A-Za-z0-9_-]+))?\/?$/);
    if (!m) {
      res.status(404).type('text/plain').send('');
      return;
    }
    const code = m[1] || '';
    if (!code) {
      res.status(404).type('text/plain').send('');
      return;
    }
    try {
      const result = await jumpIntegration.resolveByAgentCode(code);
      res.redirect(302, result.target);
    } catch (_) {
      res.status(404).type('text/plain').send('');
    }
  } catch (err) {
    next(err);
  }
});

const sites = require('./routes/sites');
const wechatCheckRoutes = require('./routes/wechat-check');
const portalPublicRoutes = require('./routes/portal-public');

app.use('/api/auth', authRoutes);
app.use('/api/admin/plan', planRoutes.adminRouter);
app.use('/api/admin/wallet', walletRoutes.adminRouter);
app.use('/api/admin/sites', sites.adminRouter);
app.use(
  '/api/admin/wechat-check',
  wechatCheckRoutes.createWechatCheckRouter({
    role: 'super_admin',
    downloadBase: '/api/admin/wechat-check',
  })
);
app.use('/api/admin', adminRoutes);
app.use('/api/team/plan', planRoutes.teamRouter);
app.use('/api/team/wallet', walletRoutes.teamRouter);
app.use('/api/team/wechat-check', wechatCheckRoutes);
app.use('/api/team/sites', sites.teamRouter);
app.use('/api/team', teamRoutes);
app.use('/api/agent', agentRoutes);
app.use('/api/hw', require('./routes/hw'));
app.use('/api/cs', csRoutes);
app.use('/api/deploy', deployPublicRoutes);
app.use('/api/jump', jumpPublicRoutes);
app.use('/api/internal/pool-certs', poolCertSync);
app.use('/api/portal', portalPublicRoutes);
app.use('/api/telegram', telegramBot.createWebhookRouter());

app.use((req, res) => {
  res.status(404).json({ code: 404, message: '接口不存在' });
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ code: 500, message: '服务器错误' });
});

const port = Number(process.env.PORT || 3000);

async function start() {
  await migrate();
  await initGeo();
  wechatBlock.startWechatBlockCheck();
  usdt.startUsdtMonitor();
  telegramBot.startTelegramBot();
  domainPool.startMaintenance();
  jumpIntegration.ensureSchema().catch((err) => console.error('[jump] ensure', err && err.message));
  jumpIntegration.startHostMaintenance();
  const server = http.createServer(app);
  attachWs(server);
  server.listen(port, '127.0.0.1', () => {
    console.log(`huazhixiao api listening on 127.0.0.1:${port}`);
  });

  const shutdown = async (signal) => {
    telegramBot.stopTelegramBot();
    console.log(`received ${signal}, shutting down`);
    setTimeout(() => process.exit(0), 1500).unref();
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
