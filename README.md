# miao-travel-server

喵的旅行日记微信小游戏、抖音小游戏轻量后端。

当前阶段：微信 V1 开发与联调已经收口。已完成微信真实登录、`user` 白名单云存档、冲突/离线/强杀保护、启动配置、微信昵称头像资料、管理端玩家查询、存档诊断/回滚、封禁/解封和脱敏错误日志。简易管理后台按本地内部工具交付，通过 `npm run dev:cloud` 使用，不建设公网静态站点。抖音环境、广告、兑换码和正式灰度观察作为后续独立阶段，不阻塞微信 V1 开发验收。

当前重构服务默认使用 `PERSISTENCE_DRIVER=cloudbase-http`。本地开发可使用 `memory`。测试服新增 `postgres`，建表、运行权限与验证步骤见 [PostgreSQL 测试服接入说明](docs/deployment/PostgreSQL测试服接入说明.md)。

## 本地运行

要求 Node.js 20.19 或更高版本。

```bash
npm install
cp .env.example .env
npm run dev
```

开发环境允许 `APP_ID`、`APP_SECRET` 为空；生产环境缺少它们会拒绝启动。真实密钥和 `CLOUDBASE_API_KEY` 只能配置在本地 `.env` 或云端 Secret 中，不得提交到 Git。

腾讯 CloudBase 内置文档数据库配置：

```bash
PERSISTENCE_DRIVER=cloudbase-http
CLOUDBASE_ENV_ID=控制台环境ID
CLOUDBASE_REGION=ap-shanghai
CLOUDBASE_API_KEY=服务端APIKey
CLOUDBASE_DATABASE_INSTANCE=(default)
CLOUDBASE_DATABASE_NAME=(default)
```

验证数据库集合和真实读写（探测记录会立即删除，且不会输出 API Key）：

```bash
npm run db:check
```

微信本地配置使用 `.env.wechat.local` 时可运行 `npm run db:check:wechat`。

## 管理员认证

V1 只保留 `admin`（超管）和 `operator`（运营）两个角色。管理员认证与玩家登录完全独立；同时配置以下环境变量后才启用 `/admin/v1/auth/*`：

```bash
ADMIN_BOOTSTRAP_ACCOUNT=root.admin
ADMIN_BOOTSTRAP_PASSWORD=至少12字符的初始密码
ADMIN_BOOTSTRAP_DISPLAY_NAME=超级管理员
ADMIN_WEB_ORIGIN=http://127.0.0.1:5173
```

首次启动会创建初始超管；已存在同账号时不会用环境变量覆盖密码。生产初始密码必须存入云端 Secret，创建完成后应按后续密码轮换流程移除或轮换。

V1 管理后台的错误日志使用 `admin_error_logs` 集合，只保存脱敏后的时间、requestId、接口模板、HTTP 状态、业务错误码和安全提示信息，不保存请求体、Cookie、Token、存档正文或错误堆栈。运行 `npm run db:check:wechat` 会自动检查并在缺失时创建该集合；运行 `npm run error-log:check:wechat` 会执行可回收的真实写入、详情读取和时间倒序列表探测。

## 重构服务的公告与图片

当前 dev 使用 [公告投放与图片目录](docs/公告投放与图片目录.md)。新公告限定环境和业务路径，使用独立集合与公告图片接口。

## 旧版公告与通用文件上传

公告独立使用 `announcements` 集合，不塞入启动配置。公共端提供分页列表和详情，管理端提供查询、新增、更新、删除；富文本正文与图片列表分开保存，图片由客户端在正文下方依次展示。公告不包含 revision、minimumClientVersion、maximumClientVersion。

后台图片先调用 `POST /admin/v1/files/upload` 上传到腾讯云 COS，再把返回的 `fileId/objectKey/url` 写入公告图片列表。COS 密钥只配置在后端：

```bash
COS_SECRET_ID=腾讯云API密钥ID
COS_SECRET_KEY=腾讯云API密钥Key
COS_BUCKET=miao-1487859276
COS_REGION=ap-guangzhou
COS_PUBLIC_BASE_URL=https://cdn.sujiegame.com
```

当前通用上传接口接收 JPEG、PNG、WebP，按文件头识别格式，单文件最大 5MB，原始字节直接写入主桶的 `admin/uploads/` 目录。WebP 转换由桶内已配置的工作流负责：同目录、同名替换后缀生成 `.webp`。服务端对 PNG/JPEG 上传检查工作流输出是否已生成，再返回公告使用的 WebP CDN 地址。

对象名为 `原文件名_YYYYMMDD_UUID.webp`，日期按北京时间（Asia/Shanghai）计算。例如 `活动海报.png` 原样上传为 `admin/uploads/活动海报_20261019_唯一ID.png`，工作流输出 `admin/uploads/活动海报_20261019_唯一ID.webp`，公告引用后者。原文件名去扩展名，清理路径、控制字符和特殊符号，最多保留 80 个字符；每次上传生成新的 UUID，更新图片时上传新文件并保存新引用，不覆盖原对象，配合 CDN 的长期不可变缓存。

接口使用管理员 HttpOnly Cookie 鉴权，浏览器不持有 COS 密钥。部署时将 `COS_BUCKET` 指向主桶并把 `COS_PUBLIC_BASE_URL` 设为上述 CDN 根域名，密钥需有主桶 `admin/uploads/*` 的 `cos:PutObject` 和 `cos:HeadObject` 权限。该配置仅影响新上传的 URL，已有公告保存的旧 URL 不会自动迁移。

## CloudBase Run 部署

仓库根目录已经提供生产用多阶段 `Dockerfile` 和 `.dockerignore`。微信首次云端部署的服务参数、环境变量与验收步骤见：`docs/deployment/CloudBase-Run微信部署说明.md`。

## 验证命令

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm audit --audit-level=moderate
```

健康检查：

```bash
curl -H 'X-Request-Id: local-check' http://127.0.0.1:3000/health
```

## 文档

- `喵的旅行日记后端开发计划-V1.md`
- `喵的旅行日记管理后台开发计划-V1.md`
- `docs/api.md`
- `docs/audits/`
- `docs/acceptance/`
- `docs/acceptance/P6-微信V1开发总体验收报告.md`
