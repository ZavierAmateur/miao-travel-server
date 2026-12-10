# 功能卡3实施计划
> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement task-by-task inline.
**Goal:** 新局不等扣体力网络，服务端懒恢复和条件扣减正确，金币继续停写。
**Architecture:** EnergyService纯计算+玩家文档原子条件写，AssetsClient体力镜像与请求时序，现有成功进关回调触发扣减。
**Tech Stack:** 现有Fastify5、CloudBase HTTP JS SDK、Cocos3.8.8、TypeScript，无新依赖。
**Spec:** docs/superpowers/specs/2026-12-09-energy-start-design.md
## Constraints and Review Focus
恢复后判断满与不足；GET和POST竞争不丢扣减；SDK真实条件写与push slice；加载失败不扣、恢复旧局不扣、连点只扣；旧GET/POST不能覆盖乐观新值或新账号；3秒截止包含401；GET失败保留镜像；不重启旧账本/金币/商店；不改真实玩家测试数据；测试服务常驻1–1。
## Task 1: 服务端恢复与原子开局
**Files:** src/domain/energy/EnergyService.ts, src/db/players.ts, src/routes/assetsRoutes.ts, src/routes/runRoutes.ts, src/loginApp.ts, src/server.ts, test/EnergyStart.test.ts。
**Interfaces:** EnergyService.read(playerId,platform) -> PlayerAssets; start(playerId,platform,opId) ->体力DTO与cost或不足错误；PlayersStore.updateEnergyIfUnchanged(id,before,next,opId?) -> boolean。
- [x] 写并运行RED：恢复边界/负数守卫/恢复到满再扣/未满不重置/去重/并发GET与扣/错误分类与身份隔离。
- [x] 实现纯函数与最多3次条件写，适配命令neq/push；GET和POST共用服务。
- [x] 全服务端测试、typecheck/lint/build；提交。Expected: 全绿，金币不写。
## Task 2: 体力镜像与本地开局
**Files:** AssetsClient.ts, RunEntry.ts, LoginStartup.ts, 首页/下一关/重玩入口、LevelActivity本地准备完成信号、ResEnergyItemView.ts，相关测试。
**Interfaces:** AssetsClient.load(identity,force?), beginRunOnce(levelId,enter) -> boolean，3秒POST；assetBalance.beginRunOnce/refresh/recoverySeconds。RunEntry负责本地棋盘就绪与失败信号，UI不等待网络。
- [x] 写并跑RED：旧GET晚到、0到期刷新、并发强制GET、单意图op、准备失败、超时/401不超过3秒、账号切换。
- [x] 最小接入三个入口与恢复事件，保持旧账本和购买领奖停用，保留Web预览。
- [x] 专项及全部客户端测试；提交。Expected: 开局不依赖回包，无负镜像，无跨账号覆盖。
## Task 3: 真实库、部署、微信包与验收
**Files:** scripts/check-energy-start.ts, docs/verification/功能卡3扣体力验收-20261209.md，安全交付目录。
- [x] 真实CloudBase隔离探针：条件写竞争仅一成功，GET/POST恢复并发、同op重复、保留8条、清理探针。
- [x] 一次全改动新鲜审查，重要问题一次修复并RED/GREEN；不启动卡片4。
- [x] 只更新已授权独立服务并保持1–1/env，线上探针通过；微信构建、现有批准PNG测试压缩、编译模块检查、普通预览二维码。
- [x] 记录9条+4类自动+真实库结果；手机结果逐条维护：1/3/4已通过，2按用户要求延期，9待验。Expected: 可扫码验收，不把脚本验证写成手机通过。

- [ ] User phone acceptance: criteria 2/9 remain pending; criteria1/3/4 passed by user report; engineering checks do not count as device acceptance.

- [ ] 2026-12-10：用户要求安卓真机弱网（第2项）后续再测，当前延期，未通过、未豁免；本轮停止QNET/USB设置，不推进卡片4。

- [x] 2026-12-10修复第4项到期0体力卡死：8项新增行为回归先RED后GREEN，42专项、1686全量通过；实际微信新包检查通过，修复版普通预览已上传。
- [x] 第4项修复后由用户真机复验通过：自动恢复、正常进关且只扣1点。第2项弱网仍延期，第9项仍待验，不推进卡片4。

- [x] 2026-12-10按用户新规则改为只读时间投影即时显示/准入，删除到期GET和重试；客户端650e8e6，56专项/1688全量/实际微信编译通过，新普通预览已上传。
- [ ] 第10项到期立即连点无资产同步等待真机验收；第2项弱网仍延期、第9项待验，不推进卡片4。
