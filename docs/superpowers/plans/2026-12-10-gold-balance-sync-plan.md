# 卡片4累计金币同步 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 普通通关金币即时落档，联网同步最新累计余额，失败使用独立5秒toast循环。

**Architecture:** 服务端对assets.coins做条件取大更新；客户端新增独立GoldClient，单key保存base与unsynced，通过AssetsClient衔接云端读取与现有显示入口。单一同步任务与独立提示计时器解耦。

**Tech Stack:** Cocos Creator 3.8.8 / TypeScript / FairyGUI / Fastify 5 / CloudBase / Node24 node:test / Vitest。

**Spec:** [2026-12-10-gold-balance-sync-design.md](../specs/2026-12-10-gold-balance-sync-design.md)

## Global Constraints

- 客户端根目录：/Users/sj/.codex/worktrees/miao-user-rebuild-client/miao-economy-v2-client。
- 服务端根目录：/Users/sj/.codex/worktrees/miao-user-rebuild-server/miao-economy-v2-server。
- 沿用codex/user-system-rebuild，不建工作树、不切main；保留已有未提交修改。
- 读ConfigManager.settings.NORMAL_MAP_GOLD，不硬编码10；balance上限99999999。
- 不做加载遮罩、金币消费、其他金币发奖源、pending数组、opId去重或多设备合并。
- 不更改EnergyService算法，不部署、不清库、不修改真实玩家、不自动打包或发布。
- toast文案必须是“请检查网络情况”，每5000ms一次，新增失败不重置提示时钟。

## Review Focus

- POST在途又通关：捕获提交量，仅确认已提交部分，新增金币继续落档和同步（任务2）。
- 云端已写入但回包丢失、或旧GET迟到：重试不重复加，GET不能倒退或重复垫高金币基准（任务1、2、3）。
- 首次没有云端基准、离线游玩并重启：先GET基准再合并奖励（任务2）。
- 持续失败与新通关交错：唯一请求任务及唯一toast循环，失败事件不改变提示节奏（任务2）。
- 资产读取、体力扣减、编辑器试玩及重复结算：金币接入只处理普通通关，不回退卡片3或重新打开旧奖励旁路（任务3）。

## Task 1: 云端累计余额接口

**Files (server root):**
- Create: src/domain/gold/GoldService.ts、test/GoldBalanceSync.test.ts。
- Modify: src/db/players.ts、src/routes/assetsRoutes.ts。

**Interfaces:**
- PlayersStore.updateCoinsIfUnchanged(id: string, before: number, next: number): Promise<boolean>。
- GoldService.sync(id: string, platform: LoginPlatform, balance: number): Promise<{coins: number}>。
- POST /v1/assets/coins 接受{balance, delta?}，JWT身份复用assetIdentity。

- [x] 写失败测试：100→130；重复130；130后旧120；并发目标110/130；金币写与体力写互不覆盖；缺JWT、伪造身份、非整数和上限；低目标不写；写冲突重读和耗尽。
- [x] `npm test -- test/GoldBalanceSync.test.ts` 先确认RED。
- [x] 实现CloudBase与Memory条件coins字段更新、GoldService与路由；不存opId、不添加金币增量。
- [x] 执行专项及`npm run typecheck`，确认GREEN。

## Task 2: 金币落档、累计同步与提示时钟

**Files (client root):**
- Create: creator/assets/scripts/net/GoldClient.ts及.meta、tests/GoldBalanceClient.test.mjs。

**Interfaces:**
- GoldClient依赖storage、key、read():Promise<{coins:number}>、sync(balance:number,delta?:number):Promise<{coins:number}>、changed()、toast()及可替换时钟。
- 暴露balance、award(delta:number)、start()、pause()、resume()、stop()；读写回包用序号/提交快照保护。

- [x] 写行为测试：100离线三局→130、重启仍130、只发最新130；base未知先GET；金币与未同步值单key一次写；写失败不假报持久化成功。
- [x] 写并发测试：110请求未回又赚10，确认后保持120并继续提交；服务器已写回包丢失；旧GET迟到；请求失败保持状态。
- [x] 写假时钟测试：t=0首次失败提示，t=2新失败不额外提示，t=5/10各一次；请求超时/重试时钟独立；暂停不积压提示；全部确认后停止；达到余额上限不会无限重试。
- [x] 用Node24执行`--experimental-transform-types --test tests/GoldBalanceClient.test.mjs`，先RED再实现并GREEN。

## Task 3: 接入真实登录、资产显示和通关

**Files (client root):**
- Modify: creator/assets/scripts/bootstrap/startup/LoginStartup.ts、creator/assets/scripts/net/AssetsClient.ts。
- Modify: creator/assets/scripts/game/gameplay/session/LevelSessionState.ts、creator/assets/scripts/game/gameplay/states/GameOverState.ts。
- Modify if required: creator/assets/scripts/game/features/player/PlayerService.ts、creator/assets/scripts/game/view/activity/home/ResGoldItemView.ts。
- Create: tests/GoldWinIntegration.test.mjs；扩展资产读取/启动专项中受影响的实际行为用例。

**Interfaces:**
- LoginStartup创建并绑定GoldClient，HTTP沿用平台请求、JWT及有界重登；生命周期调用pause/resume；CommonToast仅在UI已就绪时展示。
- assetBalance.current.coins的外部读数统一来自GoldClient.balance；原始资产快照保留云端coins，不回写乐观金币。
- 普通成功状态在等待动画前按配置award一次；LevelSessionState新局重置已结算标记；不把金币请求加入进关锁或等待链路。

- [x] 测试真实普通胜利重复回调只加一次、下一局再加；编辑器/失败不加；配置奖励不是10时按配置计算。
- [x] 测试首页/商店原有金币读数统一、体力更新不抹金币、金币同步不改体力；保留金币DAO停写与其他奖励关闭。
- [x] 测试断网仍能进下一关、401重登不阻塞UI、重连只同步最新目标；金币toast不被体力402触发。
- [x] 运行新增金币与既有AssetsRead/LoginIdentity/EnergyEntry/InstantRecovery专项，先RED再接入并GREEN。

## Task 4: 本地验证与交付记录

**Files:** 服务端docs/verification/2026-12-10-gold-balance-sync.md。

- [x] 服务端执行`npm test`、`npm run typecheck`、`npm run lint`、`npm run build`。
- [x] 客户端Node24执行`--experimental-transform-types --test --test-concurrency=1 tests/*.test.mjs`，记录实际数量与跳过，不用旧结果替代。
- [x] 对新增网络代码做定向TypeScript检查；两仓`git diff --check`；对照起始状态检查没有覆盖其他来源修改。
- [x] 本地自查请求在途新增奖励、首次无基准、回包丢失与toast时钟边界；记录源码验证与尚未执行的CloudBase/编译包/手机验收。
- [x] 交付源码及验证记录，保留原分支与现有未提交工作；部署、打包和真机验收另行安排。

## 计划自查

规格中的只加不减、云端取大、配置奖励、离线持久化、未知基准、在途新增奖励、顺序保护及独立提示循环均有任务和行为测试；后台无改动。保留已批准规则，未把参考文档中的历史验收声明当作现状。本计划建议在当前聊天直接执行，不派并行实现者，避免同时修改现有未提交的AssetsClient和players.ts。

## 实施结果

本地实现和验证完成，当前结果与审查修复见 `../../verification/2026-12-10-gold-balance-sync.md`。用户新增的空档恢复范围说明已记录；未部署、未生成微信预览、未进行真机验收。
