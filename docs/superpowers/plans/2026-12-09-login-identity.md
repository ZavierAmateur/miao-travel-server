# 功能卡 1 登录与身份 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 实现微信/抖音独立身份与后台登录，交付卡片 1 的自动、CloudBase 与真机分层验收。

**Architecture:** 新登录路由只依赖平台 provider 和身份仓储。服务器使用独立的登录启动入口，不实例化旧钱包/存档/排行服务；客户端使用简单 AuthClient 及最小启动适配，后台登录不等待首页、不切换棋盘。

**Tech Stack:** Fastify 5、@fastify/jwt、TypeScript、CloudBase、Cocos Creator 3.8.8。

**Spec:** ../specs/2026-12-09-user-system-rebuild-design.md 第 6 节。

## Global Constraints

- 只做一个 POST /v1/auth/login；不做资产读取或卡片 2。
- platform 为 wechat / douyin，两平台账号不互通；两个 provider 和客户端适配均交付。
- 一个 rebuild_miao_players 身份集合；完整 hashPlatformIdentity，保存 openId/appId，禁止覆盖初始化。
- 总登录期限 8 秒，最多初次加两次重试，每次新 code；同轮单飞，迟到结果不生效。
- 真实微信与 CloudBase 验收单独记录；未执行不记通过；抖音真机未验收。
- 不改原 system，不清旧档，不做迁移、设备绑定、session 表或登录状态机。

## Review Focus

- 空文档抛错与权限/集合缺失不能混淆：仓储测试和真实探针覆盖。
- provider 密钥错误不能映射为 code 无效：两平台成功/错误契约测试覆盖。
- 并发 create 不覆盖记录且必须存 openId：并发与重复键测试覆盖。
- 超时后 provider/HTTP 迟到不写缓存：AuthClient 用可控时钟测试覆盖。
- 登录不能启动旧云档、钱包或切场：首页/本地恢复适配的运行测试覆盖。

---

### Task 1: 后端 provider、身份仓储与单一登录服务

**Files:** 新建 src/auth/{IdentityProvider,wechatProvider,douyinProvider,LoginConfig}.ts、src/db/players.ts、src/routes/authRoutes.ts、src/loginApp.ts；调整 src/server.ts 为新服务入口；保留旧 app.ts 作参考与既有测试。

**Interfaces:** IdentityProvider.resolve(code): Promise<{openId:string}>；PlayersStore.getById/create/updateLastLogin；buildLoginApp({providers,players,jwtSecret,now})；loadLoginConfig(env)。

- [x] 写 test/LoginIdentity.test.ts：微信成功无 errcode、抖音顶层 error、code/配置/平台错误；空文档、重复键、并发注册、哈希隔离、JWT、无旧接口。
- [x] 运行新测试，确认因缺少新模块失败并保存日志。
- [x] 实现 provider、只创建仓储、route/JWT 与环境配置，复用哈希算法并允许新平台字面量；server 不创建旧服务。
- [x] 新测试通过，运行后端全量、类型和构建。

### Task 2: 客户端登录与最小启动接入

**Files:** 新建 creator/assets/scripts/net/AuthClient.ts、platform/{PlatformLogin,PlatformStorage}.ts、bootstrap/startup/LoginStartup.ts；Main.ts/LoadingActivity.ts 切换最小启动适配；HomeActivity.ts 仅增加离线提示接入；独立登录服务地址配置。

**Interfaces:** AuthClient.login/readCached/current/stop；PlatformLogin.login；PlatformStorage.getItem/setItem；LoginStartup.prepareLocalPlayer/start/stop/refresh/notifyHomeReady。

- [x] 写 tests/LoginIdentity.test.mjs：两个平台 API、新 code 重试、八秒总期限、并发合并、缓存损坏/过期、存储失败、迟到响应、离线首页与无旧接口。
- [x] 运行并保存预期失败日志。
- [x] 实现纯 TS AuthClient 与平台存储/网络封装；新本地命名空间，首次只用本地 guest 空间，登录只记录身份，不中途迁移或重建本地数据。
- [x] 接入启动，背景任务不阻塞本地恢复/首页；离线反馈复用现有 CommonToast，避免新 UI 结构。
- [x] 新测试、相关启动测试、适当全量通过；构建真实微信包并检查产物包含新模块和独立配置。

### Task 3: 集成与验收交付

**Files:** scripts/check-login-identity.ts、docs/verification/功能卡1登录身份验收-20261209.md、客户端配套测试包证据。

- [x] 用同一 PlayersStore 对真实 CloudBase 的 rebuild_miao_ 隔离目标验证缺失/重复键/并发，只写本卡临时探针 ID，并清理本次探针。
- [x] 本地 HTTP 与客户端协议互通验证；核对只发登录、不拉资产或旧云档。
- [x] 代码完成后进行一次独立只读审查，修复有反例的实质问题，再运行最终检查。
- [x] 按七项列出真实结果；未观测项如实保留，达到至少6项且必过3/4通过后记录卡片1完成，不提前启动卡片2。

## Remaining acceptance blockers

- [x] 用户批准仅测试包高质量PNG压缩；两张图集压缩后微信CLI上传成功（28.7MiB），二维码已生成。原始构建和源素材保留。
- [x] 云托管默认域名被微信后台拒绝；先绑定用户确认的自有域名、HTTPS 和 DNS，再添加 request 合法域名。用户已批准 api-test.sujiegame.com；CLI 无 SSL 申请/DNS 权限，用户确认域名/CDN/证书在账号100052871688，CloudBase在100052903026；TXT已生效且归属校验通过。新证书d0EvX01e已查询确认，域名和登录路由均已绑定成功；CNAME已添加并实际验证，两个网关TLS/健康200、登录401/no-store、资产404通过；客户端已切换新域名并重新构建，用户截图已确认微信后台request域名添加完成。DNS/CDN保持原账号。
- [x] 分层验收达到门槛：2、3、5、6、7获用户真机确认；4自动+真实CloudBase通过；1首次isNew部分观测不伪记通过。3为资源准备后的无身份/进度KV离线启动，既有新手导航不改。卡片2未开始。

## Execution rulings

用户已明确要求开始按定稿实施并先验收，直接执行本计划，无需再次选择执行方式或重复批准同一功能范围。采用当前代理直接实现，末尾独立审查。部署/手机凭证不足时先完成所有可完成工作，交付具体可验收产物。

最终交付：客户端85a0683，独立测试服务003；普通预览包无故障注入脚本，30241116 bytes。七项完整结果及限制见docs/verification/功能卡1登录身份验收-20261209.md。
