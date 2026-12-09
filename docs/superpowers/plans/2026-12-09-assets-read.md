# 功能卡2实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement task-by-task in this session.

**Goal:** 交付金币/体力只读API、按身份缓存和旧本地记账停用，先验收，不实施卡片3。

**Architecture:** 玩家文档assets字段仅在首次读取且缺失时条件初始化。客户端AssetsClient负责一次后台GET、缓存及401单次重登；只读assetBalance共用当前玩家结果，旧玩家服务与首页读取同一来源。仓库层禁止本地金币/体力变更，局内奖励计算保留。

**Tech Stack:** Fastify5、@fastify/jwt、现有CloudBase HTTP适配、Cocos3.8.8/TypeScript；无新依赖。

**Spec:** docs/superpowers/specs/2026-12-09-assets-read-design.md（用户已明确确认并授权实施）。

## Global Constraints
- coins=0，energy=10，energyMax=10，energyRecoverAt=0；毫秒时间戳，0为满体力。
- 不恢复/扣体力，不结算金币，不做道具/rev/CAS协议、云档、轮询或新后台。
- GET仅认验签JWT的playerId/platform；无身份文档不创建新玩家。沿用rebuild_miao_players。
- 不把云端快照导入旧user存档，不清本地进度，不全局关闭存储。
- 真实0有效，无缓存显示--，失败保留同账号缓存，微信/抖音资产隔离。
- 开发环境首次显示0为预期，不迁移旧金币；不保证已有玩家每次从第1关启动。
- 原本地金币/体力权威记账停用，未来服务端写入另卡，不重新开放旧写入。
- 用户已授权直接实施，不重复请求设计或执行方式确认；先交付卡片2手机验收。

## Review Focus
- 首次GET并发与数据库故障不得重置资产或误建玩家。
- 401重登与登录回调不能形成递归请求/死锁，迟到结果不能串账号。
- 不仅普通add/sub，奖励事务、购买扣款和恢复定时器也须停写。
- 跳过入账不能阻断通关、丢进度，跳过扣款不能白拿商品。
- 无缓存与合法0必须分别显示，不得用旧本地钱包或假10填空。

## Task 1: 服务端读取与只初始化一次
**Files:** 修改src/db/players.ts、src/loginApp.ts；新增src/routes/assetsRoutes.ts、test/AssetsRead.test.ts。
**Interfaces:** PlayerAssets四字段；PlayersStore.getByPlayerId(playerId,platform)、initializeAssetsIfMissing(identityDocId): Promise<boolean>；GET /v1/assets。
- [x] 先写并运行失败用例：无token/坏token/过期/越权参数拒绝，初次0/10、并发只初始化一次、已有合法0不重置、读取故障不初始化、非法资产不修复、身份平台隔离、不自然恢复。
- [x] 实现查询及条件初始化，失败保留真实错误；仅并发输家取已有资产，不建设读回框架。
- [x] 注册GET与health能力；运行全服务端测试、typecheck/lint/build；提交。
Expected: 新用例与全部既有用例通过，无资产写接口。

## Task 2: 客户端缓存、共用读数与停写
**Files:** 新增creator/assets/scripts/net/AssetsClient.ts及meta；修改LoginStartup.ts、PlayerRepository.ts、PlayerService.ts、PlayerRewardService.ts、ResGoldItemView.ts、ResEnergyItemView.ts、AdAddEnergyWindow.ts；新增tests/AssetsRead.test.mjs。
**Interfaces:** AssetsClient.select/load/stop/current；assetBalance.bind/enabled/current；createAssetsTransport GET带Bearer；事件MIAO_ASSETS_CHANGED。
- [x] 先写并运行失败用例：0缓存、未知、隔离、旧回复、一次成功读取、401只重登一次、失败保留、超时；实际仓库普通及事务写入被拦，进度提交允许；恢复停掉；奖励保持展示计划且跳过金币/体力入账；金币购买在发货前拒绝。
- [x] 实现纯客户端及只读读数代理，后台登录完成后读取、恢复网络失败后可补读，成功后不再重复。
- [x] 接入所有金币/体力getter；仓库禁止旧写路径，奖励过滤货币入账，购买拒绝，旧广告体力入口不播放广告假装发放成功。Web编辑预览旧能力保留，微信/抖音新链路停写。
- [x] 首页无缓存--，合法0正常；不显示本地恢复倒计时，不await网络。
- [x] 跑专项及全客户端测试（Node24 --experimental-transform-types --test-concurrency=2），微信重建并恢复生成config；提交。
Expected: 读数一致，旧本地金币/体力不变，局内反馈/进度可继续。

## Task 3: 真实数据库、部署与微信交付
**Files:** scripts/check-assets-read.ts；docs/verification/功能卡2资产读取验收-20261209.md；独立测试构建证据。
- [x] 隔离探针验证实际CloudBase条件初始化、并发不覆盖、已有值不变、平台隔离，清理只属于本探针的文档。
- [x] 全分支独立审查，重要问题先复现再修复；复用已授权独立测试服务与域名，仅更新该服务，不动旧服务。
- [x] 校验发布包不含凭据，云端JWT鉴权、无参数越权与API数据；微信构建包执行检查及普通预览上传（仅已批准PNG测试压缩）。
- [x] 四项分别记录自动/真实库/微信真机结果。未收到手机反馈不宣布卡片2通过，不启动卡片3。
Expected: 可扫码普通测试包与具体四项验收步骤；不伪造真机结果。

Phone gate: four device acceptance cases remain pending. Delivery is ready for acceptance; card3 is prohibited.
