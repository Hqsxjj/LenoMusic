# LenoMusic Web（Cloudflare Workers）

浏览器下载版本独立放在 worker/，不改动原 Windows / Linux 桌面程序。

## 当前实现
- 响应式网页，手机、平板、电脑浏览器均可使用。
- 酷狗、酷我音乐搜索：显示歌曲名、歌手、时长和上游返回的可用音质档。
- 只展示上游接口明确标记为免费且有文件大小的音质档位；不会尝试付费档位。
- Worker 获取远程音频并以 HTTP 流式响应传回浏览器，不将音频写入 R2/D1。
- 转发浏览器的单段 Range 请求，并保留上游的 206 / Content-Range 等响应头。
- 下载地址主机名白名单校验，避免把接口变成任意 URL 代理。

## 本地开发
需要 Node.js 与 Wrangler：

~~~bash
cd worker
npx wrangler dev
~~~

## 部署

~~~bash
cd worker
npx wrangler deploy
~~~

## GitHub Actions 自动部署
工作流在 main 分支的 worker/** 文件变更后触发。需要在 GitHub 仓库 Settings → Secrets and variables → Actions 添加：
- CLOUDFLARE_API_TOKEN：有 Workers Scripts Edit 权限的 API Token。
- CLOUDFLARE_ACCOUNT_ID：Cloudflare Account ID。

添加后，将 worker-web 分支合并到 main。后续推送到 main 的 Worker 目录改动会自动部署。

## 音源范围
已移植酷狗与酷我搜索/下载链路，并新增 `/api/sources` 能力状态接口。酷我仅接受官方接口返回完整曲目的响应，会拒绝试听预览响应。原版网易云与 QQ 适配器包含专用加密、设备指纹及账号/权限相关请求流程，尚未移植；音乐库适配器依赖第三方聚合站，也未接入。后续会先确认官方授权/公开接口与权限边界，再决定是否接入。接口可能变化或受地区、网络、平台策略影响，不承诺所有歌曲均可下载。

请仅保存你有权下载的音频，并遵守各平台服务条款及适用法律。
