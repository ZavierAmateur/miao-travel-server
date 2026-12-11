# 卡片7签到与道具 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans task-by-task. 当前采用已授权连续执行；独立服务端与纯道具队列按 dispatching-parallel-agents 隔离文件处理，主代理负责客户端集成与最终独立审查。

**Goal:** 接通服务端七日签到、金币分账、统一道具库存与耐断网的有序消费同步。
**Architecture:** 普通金币继续累计目标取大，签到累计独立返回；玩家文档中按字段CAS提交奖励与状态。客户端ToolsClient保存有序批次，AssetsClient统一读取及体力顺序保护，签到窗口不再本地发同一奖励。
**Tech Stack:** Cocos Creator3.8.8 / TypeScript / Fastify / CloudBase / Vitest / Node test。
**Spec:** /Volumes/work/Projects/cocos/喵的旅行日记/docs/功能卡7-签到与道具.md，v6。

## Global Constraints
- 继续三个既有codex/user-system-rebuild工作区，不切main、不建工作树；保留其他未提交工作，逐文件哈希保护；不自动混合提交、推送、部署或打包。
- 金币总上限99999999；体力10/10、每5分钟恢复1；道具单种0–9999。
- 微信/抖音账号隔离；签到按Asia/Shanghai自然日，一天一次，断签不清累计，七日后只重置progress。
- 每日礼包关闭、商店及图鉴禁用；不实现新广告/任务/宝箱业务领奖接口；既有正向上报仅作过渡。
- toolOps仅最近32笔；同批单号和内容固定，持久化先于网络；客户端仍不等待网络才使用道具。
- 无新集合、无旧道具迁移、缺字段补0保留其他资产；所有新增.ts补稳定.meta。

## Review Focus
- 签到与普通金币上传交错及丢包：普通100+20+签到100最终220（任务1、3）。
- 9998道具本地+1、服务端+1、再用1：最终9998，顺序不被净额抵消（任务2）。
- 领奖/开局扣体力交错及旧GET：不取消新的本地扣减；后台、401不串号（任务3）。
- 本地写入失败及进程中断：队列和确认一起保存；不重复领取、不假报成功（任务2、3）。
- 旧缓存、零字段与总额封顶：保留已确认收益，升级不污染普通基准、不无限重试（任务1、3）。

## Task1 服务端（worker server，独占server/src及server/test）
- [x] 先写SevenSignAndTools.test.ts和金币分账并发/字段CAS测试，观察RED；完整基线单独记录。
- [x] 新建domain/rewards/RewardAssetsService.ts（read/claimSeven/applyTools及共用工具发放纯函数）；db/players.ts新增按字段CAS和缺字段初始化，保留能源/广告/关卡字段。
- [x] assetsRoutes.ts新增POST /v1/checkin/seven、/v1/assets/tools/apply；GET新增sevenSignCoins/tools/toolOps/sevenSign；409完整状态；JWT、body白名单与异常分类。
- [x] GoldService.ts普通累计同步配合签到累计共同封顶，成功同时返回coins和sevenSignCoins，现有EnergyService仅必要兼容。
- [x] GREEN并完成server npm test/typecheck/lint/build，返回新接口示例和实际文件清单。

## Task2 客户端道具同步纯模块（worker tools，只写ToolsClient.ts及.meta、ToolsClient.test.mjs）
- [x] 写行为测试并观察RED：丢包同号重试、重进、确认期间新消费、同快照核销、封顶顺序、±99拆批、本地写失败、旧回包和owner生命周期。
- [x] 实现ToolsClient：constructor({key,storage,post(batch,canSend),changed,timer?,uuid?})；current:Tools、change(delta):boolean、beginRead():number、acceptSnapshot(snapshot,ticket):void、start/pause/resume/wake/stop。Tools/ToolsSnapshot导出。
- [x] 内部请求5秒期限、单请求在途、失败前台5秒重试；同一固定批次重试；beginRead用于所有外部GET/签到请求，快照按ticket防迟到。缓存没有时库存全0，不采用旧user道具。
- [x] GREEN及定向TypeScript校验；主代理接入时不改该模块。

## Task3 客户端金币、AssetsClient、签到接线（worker main，独占其他client文件）
- [x] RED：GoldSignSplit.test.mjs固定ordinaryBase/unsynced与签到独立缓存、丢包、封顶；SevenSignClient.test.mjs及真实UI集成测试。
- [x] GoldClient.ts增加签到累计缓存与acceptSevenSignCoins(value)，balance显示总额而上传只用普通目标；旧缓存按签到0处理；GET不重置dirty普通基准。
- [x] 新增SevenSignClient.ts校验/状态归一化；AssetsClient.claimSevenSign()复用写屏障与有界401，完整409当状态成功读取；状态与工具读取同快照，领奖回包不直接重发本地奖励。
- [x] LoginStartup.ts构造每账号ToolsClient并统一GET/签到快照ticket、transport、生命周期，接入assetBalance工具变化和签到facade；旧账号回包拒绝。
- [x] PlayerService/PlayerRewardService将道具本地增减转入队列；PlayerJourneyService/PlayerChannelService读取服务端签到状态；PlayerRepository取消资产模式新号hint2。
- [x] SevenDaySignWindow解除新模式拦截，按钮防连点、服务端状态展示、网络失败可重试；SignDay/SignDay7及红点/首次奖励读口径一致。编辑器及assetBalance=false保留原路径。
- [x] GREEN定向与client全量；严格定向TS，工程级诊断对比基线；不冒充Cocos构建或手机验收。

## Task4 集成审查与交付
- [x] 审查28项规格覆盖、前卡兼容、所有权、持久化和性能；独立审查，重要问题以RED→GREEN修复。
- [x] 最终client/server套件与类型/lint/build按修改范围核验一次，记录未执行的平台验收。
- [x] 写docs/verification/2026-12-11-card7-checkin-tools.md，更新计划/进度；交付本地开发结果，不自动部署。
