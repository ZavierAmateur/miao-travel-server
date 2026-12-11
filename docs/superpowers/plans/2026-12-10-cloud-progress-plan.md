# 卡片5最高已通关关卡云同步 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 仅同步最高已通关关卡，离线先落玩家档，联网取大，恢复主线不重置局内棋盘。

**Architecture:** 服务端新增独立进度服务与JWT路由，CAS仅更新玩家save字段；客户端ProgressClient负责本地重试、单任务限流和网络重试，PlayerService是字段统一写入口。现有金币提示时钟保持，新增共用展示去重器，两个业务独立停止。

**Tech Stack:** Cocos Creator 3.8.8 / TypeScript / Fastify / CloudBase / Vitest / Node24 node:test。

**Spec:** ../specs/2026-12-10-cloud-progress-design.md

## Global Constraints

- 沿用现有三个codex/user-system-rebuild工作区，不新建分支或工作树。
- 仅新增highestClearedLevel，默认0；取大，合法范围0..99999；不裁剪历史最高。
- 星星不新增读写、不上传、不恢复；不启用旧全量云档，不迁移旧档。
- 不改金币及体力业务规则，保留全部已有未提交修改；后台不改。
- 不部署、不打包、不修改真实玩家、不自动提交混有其他来源的工作区。
- 两次发送开始间隔至少5000ms，失败后再等5000ms；超时5000ms；前后台暂停恢复。
- 本地落档先于上传；写失败不阻塞结算，只重试本地；提示文案“请检查网络情况”。

## Review Focus

- 写12失败后又通关13，重试只保存13；回包确认后的本地重试不制造网络请求（任务2）。
- 发送12后本地到13、旧回包及超时迟到：最高值不降、只一个活跃任务（任务2）。
- 旧本地level9与云端5，恢复仍9；云端150配置120，记录150入口120；主动重玩保持所选（任务3）。
- 网络错误转400、本地错误，存档提示撤销且金币提示继续；后台不补弹（任务2/3）。
- 同一玩家进度首写、金币、体力并发互不覆盖；CAS耗尽达标才可成功（任务1）。

### Task 1: 服务端独立进度接口

**Files:** src/domain/progress/ProgressService.ts; src/routes/progressRoutes.ts; src/db/players.ts; src/loginApp.ts; test/ProgressSync.test.ts。

**Interfaces:** PlayerProgress={highestClearedLevel:number,saveUpdatedAt:number}; PlayersStore.updateProgressIfUnchanged(id,before:PlayerProgress|undefined,next):Promise<boolean>; ProgressService.sync(id,platform,target):Promise<PlayerProgress>; POST /v1/saves/sync。

- [x] 写路由行为测试：默认初始化、取大、重复及乱序、并发首写、JWT/平台隔离、非法值、与金币体力并发、CAS耗尽、CloudBase查询边界。
- [x] 运行npm test -- test/ProgressSync.test.ts，Expected: RED，路由未存在导致404。
- [x] 实现独立服务、局部CAS、JWT路由并注册到实际loginApp，不读资产。
- [x] 同一专项及npm run typecheck，Expected: GREEN。

### Task 2: 客户端进度同步任务及提示展示

**Files:** creator/assets/scripts/net/ProgressClient.ts; creator/assets/scripts/net/NetworkNotice.ts; tests/ProgressClient.test.mjs; tests/NetworkNotice.test.mjs。

**Interfaces:** ProgressClient依赖read():number、persist(value):void、sync(value,canSend):Promise<PlayerProgress>、networkFailed(active):void和可替换时钟；暴露recordWin(value)、requestSync()、start(foreground)、pause/resume/stop。NetworkNotice共用展示，按来源清除，不代管业务请求。

- [x] 写假时钟行为测试：持久化先行、离线重启、5000ms节流及失败等待、在途新进度、超时晚到、400清提示、后台恢复、保存失败12到13、已确认回包只重试本地。
- [x] Node24运行新专项，Expected: RED，模块未实现。
- [x] 实现同步任务及网络提示展示去重，网络失败和本地失败分离。
- [x] 运行新专项，Expected: GREEN。

### Task 3: 真实玩家档、通关、登录与入口接入

**Files:** PlayerState.ts; PlayerService.ts; LoginStartup.ts; GameOverState.ts; HomeActivity.ts; MajorActivityNavigator.ts; net/ProgressRuntime.ts; net/ProgressTransport.ts; net/GoldClient.ts; tests/ProgressIntegration.test.mjs; tests/LoginIdentity.test.mjs。

**Interfaces:** userController.highestClearedLevel及mergeHighestClearedLevel(value):void统一字段写入并立即落档；ProgressRuntime绑定上述依赖，applyCampaignEntry()只提升主线，实际入口按配置封顶；transport JWT单次401重登有界，拒绝迟到发包。

- [x] 先写真实方法/登录/通关入口行为测试：普通胜利、试玩排除、重复取大、保存失败不卡结算、首页恢复、主线下一局及主动重玩、云端迟到不改棋盘。
- [x] 运行专项，Expected: RED，接入能力缺失。
- [x] 接入最高记录、独立传输和前后台；复用现有平台登录，不启用旧云档；只调整金币toast展示，不动其业务。
- [x] 跑新增与既有LoginIdentity/GoldWinIntegration/GoldBalanceClient/InstantRecoveryAdmission专项，Expected: GREEN。

### Task 4: 全量验证与交付记录

**Files:** 服务端docs/verification/2026-12-10-cloud-progress.md。

- [x] 服务端npm test/typecheck/lint/build，Expected: 全部通过，若有基线问题分开记录。
- [x] 客户端Node24 --experimental-transform-types --test --test-concurrency=1 tests/*.test.mjs；新增网络代码定向TypeScript检查；两仓git diff --check。
- [x] 核对起始快照，保留其他来源改动；做一次独立审查，修复重要发现后运行相关及全量验证。
- [x] 记录源码验证的实际结果，列出未部署、未编译包、未手机验收；交付用户，不推进下一卡。


## 执行记录

2026-12-10：四项任务已完成。原规格入口公式及验收编号已修正；实施及验证见../../verification/2026-12-10-cloud-progress.md。
审查后将回包应用收紧为只保存历史记录，冷启动仅在真正派发新局时应用入口；有效旧棋盘续局保持原关号。先使旧续局可靠失效，再持久化更高主线关号。
沿用已有混有其他来源修改的工作区，不自动提交或合并；本轮差异以输出目录before快照与manifest进行审查。按用户明确授权连续实施，不重复请求计划批准。
