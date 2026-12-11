# 188 部署配置（从现网导出，不含密钥）

- `nginx/backend/conf.d/`：后端 188（hzx188.cc）nginx 配置，以及供前端反代的内部 9080 入口。
- `nginx/frontend/conf.d/`：前端 188 nginx 配置。
  - `hzx-pool-host-{zdc.intl-fanya,2wy.intl-fanyasports,nng.intl-fyesports,h4y.intl-jnsport,1z5.official-fanyasports,rki.official-milansports,dpq.pc-bggame}.com.conf`：7 个 API 跳转域名，只代理 `/api/<code>`，其余路径返回空白 404。
  - 另附一个会话站点示例 `hzx-pool-host-qap.jer.app-bggame.com.conf` 和一个泛域名池示例 `hzx-pool-intl-fanya.com.conf`。其余自动生成的池配置是同一模板，未全部收录。
- `frontend-pool-sync/`：前端服务器 `/opt/hzx-pool-sync` 的证书同步代码。它和后端 `src/lib` 里的同名文件不完全相同：前端这份包含 API 跳转域名的 jump-only 配置生成逻辑。运行时从 `/etc/hzx-pool-sync.env` 读取 `POOL_CERT_SYNC_TOKEN`，该文件未收录。
- `systemd/`：后端 `huazhixiao.service`，以及前端 `hzx-pool-certs.service` / `.timer`。

证书私钥不在本目录中；nginx 配置只引用证书路径。
