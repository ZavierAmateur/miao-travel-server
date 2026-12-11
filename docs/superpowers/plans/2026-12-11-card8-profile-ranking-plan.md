# 卡片8资料与排行榜实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans。用户已确认v7并要求开始开发，直接在当前会话顺序执行。

**Goal:** 资料接新JWT，微信/抖音独立关卡榜，微信好友榜沿用微信昵称与openid识别。

**Architecture:** 新入口loginApp注入独立重构资料库和榜库。旧排行榜仓储增加显式重构模式（只升不降、平台内排名），旧后台回滚默认语义保留。客户端复用资料服务的本地修改骨架；增加有界JWT请求和列表分页模型，运行时替换现有榜页数据并启用好友tab。

**Tech Stack:** Fastify/TypeScript/CloudBase；Cocos3.8.8/FairyGUI/微信开放数据域。

**Spec:** outputs/card8-dev-20261211/spec-approved.md（原文：/Volumes/work/Projects/cocos/喵的旅行日记/docs/功能卡8-排行榜与资料.md，v7）

## Global Constraints

- 现有三个codex/user-system-rebuild工作区，不建新树、不切main；其他未提交改动保留，逐文件哈希保护。
- 微信、抖音各榜，平台取JWT；不返回其他玩家ID。其他原生平台本卡不接入。
- 微信登录下发自己的openId；不恢复Env.token/旧SDK登录。
- 上限150，min(highestClearedLevel+1,150)；时间取云存档saveUpdatedAt，首次无存档取玩家createdAt。
- 只新增/条件更新，不建排行榜队列、锁服务、昵称补偿任务。存档额外等待最多300ms，超时为结果未知。
- 微信好友键rebuild_miao_level；同值成功才去重，失败后打开榜/联网可补。
- 微信好友昵称来自微信；自建榜保存资料时顺带更新一次，失败允许旧值。
- 本轮不部署、不创建云集合、不打预览、不改后台；不自动提交混合工作。

## Review Focus

- 旧登录JWT失效重登不能重置同账号正在保存的本地资料。
- 首次建榜竞争、同毫秒不同成绩、迟到写入均不能降低成绩或改同关到达时间。
- 返回页、自身名次/count必须同平台，昵称更新不动资产。
- 隐藏页面、换tab和重登时迟到列表不能覆盖当前页面，不得展示抖音模拟榜。
- 微信上报失败重试、过程中更高成绩与迟到回调不误记lastPublished。

## Task 1：服务端资料、分榜、openid

Files: 新src/db/profiles.ts、src/domain/leaderboard/RebuildLeaderboardService.ts、src/routes/profileRoutes.ts、src/routes/leaderboardRoutes.ts；改loginApp.ts/server.ts/authRoutes.ts/progressRoutes.ts及两个榜仓储/榜模型；test/RebuildProfileLeaderboard.test.ts。

Interfaces: ProfileStore.get/put；RebuildLeaderboardService.sync(playerId,platform), updateProfileOnce(profile), page(playerId,platform,offset,limit)；buildLoginApp可注入profiles/leaderboard，内存仅用于测试；生产server.ts明确注入CloudBase。

- [x] 写新入口行为测试：资料404→JWT读写/校验/隔离；分榜/无他人ID/self/150/同关时间/补写/300ms；登录openid。
- [x] 新测试RED后实现；CloudBase捕获新增冲突、CAS重读和平台排名查询测试RED→GREEN。
- [x] 跑相关旧登录/进度/榜测试，保留旧后台回滚；类型、lint及服务端全量。

## Task 2：客户端资料与分榜

Files: 新net/PlayerOnlineClient.ts、net/LeaderboardClient.ts；改PlayerProfileService.ts、LoginStartup.ts、AuthClient.ts、UserSettingsWindow.ts、RankingActivity.ts；对应测试与meta。

Interfaces: onlinePlayers.bind(api,baseUrl,identity,reauthenticate)，profile GET/PUT与leaderboard GET在5秒总期限内最多一次401重登；LeaderboardClient按owner分页、保留失败前数据/取消迟到回包；profile服务bind新传输后start/ready。

- [x] 写真实服务/请求模型测试：新响应、401/无回包、资料串行/重登、本地持久补传、分页失效与保留数据。
- [x] RED→GREEN实现资料、新模型和现有榜页，真实按钮/tab/分页/self行联动测试。
- [x] 旧编辑预览保留，真实微信/抖音不展示模拟全区榜；相关旧测试更新有意改变的行为。

## Task 3：微信好友榜与最终验证

Files: 新WechatFriendLevelPublisher.ts；改WechatFriendLeaderboard.ts、ProgressRuntime.ts、LoginStartup.ts、open-data-context/ranking-core.js；对应新/旧测试。

Interfaces: publisher.bind(owner+openId), ready(confirmedLevel), publish()，单个在途、成功才记录，网络恢复/进度确认/开好友页触发；已有渲染show改新身份，昵称来源不变。

- [x] RED→GREEN验证openid/新键/150/失败补报/更高成绩/隐藏与重登生命周期；不重启旧SDK。
- [x] 客户端全量、服务端全量/typecheck/lint/build、客户端定向类型检查与工程基线对比，git diff --check。
- [x] 一次独立最终审查，必要问题先复现再修；记录验证与真机待验项，保留工作区待用户后续部署指令。
