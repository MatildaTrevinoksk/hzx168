require('dotenv').config();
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
const deployLib = require('./lib/deploy');
const qwen = require('./lib/qwen');
const { migrate } = require('./db/migrate');
const { initGeo } = require('./lib/geo');
const { attachWs } = require('./ws');
const wechatBlock = require('./lib/wechat-block');
const domainPool = require('./lib/domain-pool');
const poolCertSync = require('./routes/pool-cert-sync');

const app = express();
app.disable('x-powered-by');
app.use(helmet());
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '2mb' }));

app.get('/api/health', (req, res) => {
  res.json({ code: 0, message: 'ok', name: '花知晓管理系统' });
});

app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/team', teamRoutes);
app.use('/api/agent', agentRoutes);
app.use('/api/cs', csRoutes);
app.use('/api/deploy', deployPublicRoutes);
app.use('/api/internal/pool-certs', poolCertSync);
const portalPublicRoutes = require('./routes/portal-public');
app.use('/api/portal', portalPublicRoutes);
// 已下线：域名商城、我的钱包、余额充值（接口不再挂载，历史数据与站点保留）
// const domainShop = require('./routes/domain-shop');
// app.use('/api/admin/domain-shop', domainShop.adminRouter);
// app.use('/api/team/domain-shop', domainShop.teamRouter);
// const wallet = require('./routes/wallet');
// app.use('/api/team/wallet', wallet.teamRouter);
// app.use('/api/admin/wallet', wallet.adminRouter);
const sites = require('./routes/sites');
app.use('/api/team/sites', sites.teamRouter);
app.use('/api/admin/sites', sites.adminRouter);
const wechatCheckRoutes = require('./routes/wechat-check');
app.use('/api/team/wechat-check', wechatCheckRoutes);
app.use(
  '/api/admin/wechat-check',
  wechatCheckRoutes.createWechatCheckRouter({
    role: 'super_admin',
    downloadBase: '/api/admin/wechat-check',
  })
);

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
  deployLib.startSessionSync();
  wechatBlock.startWechatBlockCheck();
  domainPool.startMaintenance();
  qwen.warmup();
  const server = http.createServer(app);
  attachWs(server);
  server.listen(port, '127.0.0.1', () => {
    console.log(`huazhixiao api listening on 127.0.0.1:${port}`);
  });

  const shutdown = async (signal) => {
    console.log(`received ${signal}, shutting down`);
    setTimeout(() => process.exit(0), 1500).unref();
    try {
      await qwen.closeAll();
    } catch (_) {
      /* ignore */
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
