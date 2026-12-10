# hzx168

花知晓管理系统。

- [`frontend/`](frontend/) — Vue 3 + Vite + Element Plus web app
- 仓库根目录 — Node.js + Express + PostgreSQL API

## 后端

这是花知晓管理系统的 API 服务（Node.js + Express + PostgreSQL）。

### 运行

1. 安装 Node.js 20+ 和 PostgreSQL。
2. 复制 `.env.example` 为 `.env`，填写数据库和 `JWT_SECRET` 等配置。不要把真实密码提交进仓库。
3. 将 ip2region 的 `ip2region_v4.xdb`、`ip2region_v6.xdb` 放到 `data/`（或通过 `IP2REGION_DIR` 指定目录）。
4. 安装依赖并启动：

```bash
npm install
npm start
```

首次初始化数据库可用 `npm run init-db`（需要在 `.env` 中配置管理员账号）。

默认监听 `127.0.0.1:3000`。生产环境由 Nginx 反向代理。

### 说明

- 仓库不包含 `.env`、数据库密码、管理员密码和上传文件。
- `data/*.xdb` 体积较大，不纳入版本库，需自行放置。
- WebRTC TURN 只从环境变量读取。`.env.example` 里的 `WEBRTC_TURN_URL`、`WEBRTC_TURN_USERNAME`、`WEBRTC_TURN_PASSWORD` 是占位注释，不要提交真实账号。

### 客服通话

- `GET /api/cs/webrtc-config` 返回 ICE 服务器。配置了 `WEBRTC_TURN_URL` 时会附带 TURN。
- WebSocket 通话信令在 `src/ws.js`。`call.ringing` 只发给仍然打开的连接；对端没有真正收到时立即结束，而不是空响 60 秒。

### 站点与微信拦截

- 会话首次进入时记录自有站点链接（`conversations.entry_url`）。工作台只展示自己的域名。
- 进程启动后定时检测站点是否被微信拦截。团队端可调用 `POST /api/team/sites/check-wechat` 和 `POST /api/team/wechat-check`。
- 域名商城（`/api/admin/domain-shop`、`/api/team/domain-shop`）和钱包（`/api/admin/wallet`、`/api/team/wallet`）路由不再挂载。历史表和站点数据仍保留。

### 部署接口与入口部署

已启用的部署接口、以及入口部署，对所有一级团队默认开放。`team_platform_grants` 和 `team_portal_grants` 仍保留历史数据，访问时不再读取。管理端不再提供按团队授权的页面或接口。

- 管理端：`/api/admin/deploy-platforms`（只返回接口本身的配置；用户列表里的 `platformGrants` 只是历史记录）
- 团队端：`/api/team/deploy-platforms`、`/api/team/hosted-accounts`、`/api/team/deploy-targets`、`/api/team/deploy-links`
- 团队端入口：`/api/team/portal/overview`、`/api/team/portal/entries`（`enabled` 恒为 true）
- 客服端（只读，不含凭证）：`/api/agent/hosted-accounts`、`/api/agent/deploy-links`
- 公开：`/api/deploy/bind/:ticket`、`/api/deploy/go/:publicId`、`/api/portal/:slug`
