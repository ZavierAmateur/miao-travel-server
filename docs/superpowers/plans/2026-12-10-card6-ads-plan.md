# Card6 Ads Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 广告体力服务器发奖与持久补领，翻牌机仅补差且本局防重复。
**Architecture:** AdEnergyService+PlayersStore原子CAS；AdEnergyClient持久单笔任务经AssetsClient统一体力屏障；AdEnergyRuntime与LoginStartup复用身份/生命周期/NetworkNotice；LevelSessionState单局差额领取。
**Tech Stack:** TypeScript, Fastify/Vitest, Cocos3.8.8/FairyGUI, Node24 tests, CloudBase既有player集合。
**Spec:** docs/superpowers/specs/2026-12-10-card6-ads-design.md

## Global Constraints
既有工作树codex/user-system-rebuild；保留未提交工作；无新依赖、集合或SSV；固定+3不限次；体力上限10、恢复300000ms；每用户最近32单不跨天清；失败单持久同号重试，不自动覆盖或过期；金币用awardGold；不自动部署/发布。

## Review Focus
1. 同体力余额但并发核销不同单号必须比较奖励版本，不能只比较体力。
2. 领奖成功与本地清理失败只能重试本地清理，不反复发奖或再播广告。
3. 旧领奖回包与新扣体力交错不能抹掉乐观扣减。
4. 隐藏/重开窗口及新对局不能让旧广告回调跨局入账。
5. 旧待领取不得被新播放覆盖，过一天仍可同号补领。

### Task 1: 服务端广告体力
Files: src/domain/energy/AdEnergyService.ts, src/db/players.ts, src/routes/assetsRoutes.ts, test/AdEnergy.test.ts.
Interface: PlayerAdEnergy{date,count,claimIds}; updateAdEnergyIfUnchanged(id,beforeAssets,beforeReward|undefined,nextAssets,nextReward):Promise<boolean>; AdEnergyService.claim(id,platform,claimId)产生五字段响应。
- [x] 写路由/存储测试：恢复未满、加满、满时核销、重复/跨天、32窗口、并发同/异单、金币/扣体力并发、JWT和非法输入、CAS耗尽、精确CloudBase patch。
- [x] npm test -- test/AdEnergy.test.ts，确认缺路由404/缺存储方法的RED。
- [x] 最小实现并GREEN；npm test/typecheck/lint/build。

### Task 2: 客户端体力补领与入口
Files: net/AdEnergyClient.ts/meta, net/AdEnergyRuntime.ts/meta, net/AssetsClient.ts, bootstrap/startup/LoginStartup.ts, view/window/adAddEnergy/AdAddEnergyWindow.ts; tests/AdEnergyClient.test.mjs, AdEnergyIntegration.test.mjs, LoginIdentity.test.mjs及被新接口影响的真实夹具。
Interface: AdEnergyClient(持久storage,key,claim,networkFailed,changed), complete(claimId), pending, available, start/pause/resume/wake/stop；AssetsClient.claimAdEnergy(claimId,canSend)；assetBalance代理该方法；adEnergyRewards.bind/available/pending/complete与播放资格。
- [x] 先测试持久后发送、网络同号/重启/24小时、400、存储失败、清理失败、暂停和超时、真实AssetsClient交错及UI未完成/满值/重复回调，确认RED。
- [x] 实现单笔任务与有界HTTP401，接入统一体力屏障；仅当前快照可更新，冲突后协调读取，UI不等网络。
- [x] 接入LoginStartup生命周期和共享提示，体力窗读取统一镜像并复用播放；补充真实启动/窗口测试。
- [x] 专项GREEN，客户端全量与定向TS。

### Task 3: 翻牌机差额及交付核查
Files: game/gameplay/session/LevelSessionState.ts, game/view/window/keno/ViewKeno.ts, tests/KenoGold.test.mjs。
Interface: LevelSessionState.awardKenoGoldOnce(target,award):boolean，私有状态仅新局清理；actual current session guard。
- [x] 先验证已发10目标30补20、目标45补35、窗口重开/回调两次、新局旧回调、入账失败可重试、未完成不发及不在展示时发基础金币，确认RED。
- [x] 实现并跑专项GREEN、客户端/服务端全量、TS、diff检查。
- [x] 一次独立完整增量审查；必要项一个RED/GREEN修复批次；记录验证与真机待验，保留现有未提交工作不擅自部署。
