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

### 部署接口

部署平台、托管账号和部署链接相关接口：

- 管理端：`/api/admin/deploy-platforms`、`/api/admin/users/:id/platform-grants`（用户列表含 `platformGrants`）
- 团队端：`/api/team/deploy-platforms`、`/api/team/hosted-accounts`、`/api/team/deploy-targets`、`/api/team/deploy-links`
- 客服端（只读，不含凭证）：`/api/agent/hosted-accounts`、`/api/agent/deploy-links`
- 公开：`/api/deploy/bind/:ticket`、`/api/deploy/go/:publicId`
