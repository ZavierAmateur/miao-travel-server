# 玩家主键调整、GET耗时与卡片1复验

2026-12-10。本轮依据用户后续明确授权实施；沿用三个 `codex/user-system-rebuild` 工作区。代码留在工作树，未自动提交、部署、清库或更新微信预览。后台无改动。

## 最终数据契约

- `playerId` 是全局唯一的8位用户ID，仍使用原分号器；10000001保留，普通号从10000002开始。平台独立账号分配不同号码。
- 玩家文档 `_id = "p_" + playerId`，承载玩家信息、资产及recentOps。
- 登录映射 `_id = "i_" + sha256(JSON.stringify([platform, appId, openId]))`，`kind=identity`，指向同一playerId，不存资产。同一集合保留既有分号器文档。
- 登录验证code后，先主键读映射，缺失时原子领取映射，再主键读/创建玩家。并发输家跟随获胜映射；映射成功而玩家创建失败时，下次重试沿用已领取ID。重复登录保留资产、创建时间和其他字段，仅更新lastLoginAt。
- JWT业务身份只有playerId/platform，另有iat/exp，不再签发身份哈希或文档_id。资产及开局接口统一由JWT派生 `p_<playerId>`，不接受调用者指定身份；移除按playerId条件查询接口。
- 客户端身份缓存键改为 `:identity:player-id-v2`；资产缓存为 `:assets:<platform>:p_<playerId>`。旧缓存留存但不读取，本地玩法存档规则没有改动。

## 范围与原有工作保留

服务端起始HEAD为65811a3，客户端起始HEAD为650e8e6。起始未提交tracked改动备份为server-before.patch，原有三个untracked文件及EnergyService原件保存在original目录。

本次没有改动EnergyService.ts：已与进入任务时备份逐字节比较并保存SHA256到scope-proof.json。客户端产品源码只有两处缓存键变更，体力投影、恢复、乐观扣减、错误保留和请求隔离算法均未修改；金币继续停写。初次类型检查与lint暴露的探针适配问题均修复，最终检查通过。

## GET耗时对比

测量路径为本机HTTP服务→真实测试CloudBase，接口为 `GET /v1/assets`。服务端时间来自同一响应的Server-Timing（onRequest到onSend，包括数据库等待）；端到端时间从发请求前到完整JSON响应接收完毕。探针预先注入临时玩家资产，准备、写入种子和清理时间不计入GET。

这不是手机或线上HTTPS测量，也不包含微信登录、CDN或界面渲染。修改前基线是进入任务时已有未提交实现的“JWT携带哈希_id、按哈希主键读取”；修改后按p_主键读取。两者均为主键读，以下差异不能据此认定为主键命名带来的性能增益，包含网络和运行环境波动。

每行是一条独立GET请求的服务端/端到端配对结果，单位ms，均返回200。

| 场景/次序 | 修改前服务端 | 修改前端到端 | 修改后服务端 | 修改后端到端 |
| --- | ---: | ---: | ---: | ---: |
| 稳定读取1 | 86.71 | 92.85 | 70.71 | 75.42 |
| 稳定读取2 | 76.76 | 78.64 | 72.30 | 73.13 |
| 稳定读取3 | 81.33 | 82.22 | 71.88 | 72.54 |
| 稳定读取4 | 99.25 | 99.81 | 72.58 | 73.38 |
| 稳定读取5 | 77.18 | 78.06 | 80.66 | 81.47 |
| 到期恢复1 | 157.95 | 159.08 | 149.42 | 150.32 |
| 到期恢复2 | 168.53 | 169.47 | 127.61 | 128.14 |
| 到期恢复3 | 162.41 | 163.33 | 140.79 | 141.41 |
| 到期恢复4 | 155.65 | 156.35 | 134.21 | 134.84 |
| 到期恢复5 | 149.62 | 151.19 | 157.36 | 158.10 |

稳定读取5次中位数：服务端81.33→72.30，端到端82.22→73.38；到期恢复中位数：服务端157.95→140.79，端到端159.08→141.41。到期场景保留既有懒恢复原子写回，成本与稳定只读不同。两轮临时探针均清理成功，原始数据在latency-before.json、latency-after.json与latency-comparison.json。

## 卡片1登录验收复跑

本轮自动测试：服务端41文件、263项全部通过；typecheck、lint、build通过。客户端1692项，1690通过、2条既有跳过、0失败；登录/资产/即时恢复/缓存专项45项通过。

真实CloudBase复验使用本地实际Fastify应用、CloudBase仓储和测试集合；平台resolve采用自有临时身份，不把它描述为微信真机code换取验证。

- 单进程内两个应用和仓储实例，6次并发首次登录：同一playerId、仅一个isNew；一条i_映射、一条p_玩家，本轮owned集合内没有额外p_玩家。
- 连续5次重新登录同ID；同openid在微信/抖音分配不同ID；两个仓储并发分配8个不重复号码。
- JWT只含playerId/platform/iat/exp；篡改和过期JWT均401，重新登录恢复原ID；损坏映射500，不新增玩家。
- 缺文档及真实_id重复键错误识别通过；临时高号计数器隔离真实序列；所有本轮拥有的临时文档清理并回读确认。
- 客户端自动复跑离线、网络恢复、坏缓存/凭证、换号及迟到包隔离；旧身份键和旧资产键不被新版本读取。

真实库结果为card1-cloudbase.json。新结构尚未部署，也没有生成新预览，因此本轮手机验收未重跑，不能把旧包卡片1的真机通过记录直接算作新结构通过。卡片3第10/9项仍待真机，第2项弱网继续延期；不进入卡片4。

## 旧索引与切换条件

真实库首次探针失败：`playerId_platform_unique`为非稀疏唯一索引，临时计数器的null/null键即与既有计数器冲突；映射与玩家共享playerId也将冲突。已仅移除重构测试环境、rebuild_miao_players集合中的这一个旧二级索引；回读确认_id_和_openid_1保留，未删玩家文档或重置真实计数器。

旧ensure-player-index.ts已保留原件备份并退役，`--apply`在本地报LEGACY_PLAYER_INDEX_RETIRED退出，不再调用云CLI。对应失败测试在旧脚本上确实执行了CLI，在修正后通过。索引删除使用腾讯云官方UpdateTable/DropIndexes接口，字段依据：[修改索引文档](https://cloud.tencent.com/document/product/876/127964)、[DropIndex数据结构](https://cloud.tencent.com/document/api/876/34822#DropIndex)。操作与回读结果在index-before.json、index-drop-result.json、index-after.json。

本轮不清库、不改当前JWT密钥。未来若清库并将数字ID重新分给其他用户，必须同时轮换JWT_SECRET并停用旧签名密钥/旧实例，再接纳新账号；不能只依赖缓存改键或拒绝带_id的令牌，历史版本也签发过playerId-only JWT。已用隔离应用验证“清空数据+换签名”后，同数字ID的旧令牌在资产及开局接口均401，新令牌可正常访问。

一次独立只读审查发现的旧索引入口问题已用RED→GREEN修复；ID复用问题作为实际切换前置条件记录并做隔离验证；探针进程数的报告已更正为1进程、2应用实例。未再次循环审查。

## 证据命令

服务端：`npm test`、`npm run typecheck`、`npm run lint`、`npm run build`。

客户端：Node24 `--experimental-transform-types --test --test-concurrency=1 tests/*.test.mjs`。

真实库卡片1：`node --env-file=.env.login.local --import tsx scripts/check-login-identity.ts --apply`。

GET：`node --env-file=.env.login.local --import tsx scripts/check-assets-latency.ts --apply --local`。密钥只从忽略文件读取，不复制到报告或代码。

## 2026-12-10 字段过滤与真机反馈复核

已补齐PlayerDoc及登录创建的kind=player、登录玩家kind校验，以及3个探针字段过滤遗漏。新增真实库同号player/identity共存过滤断言后，最终4处playerId字段查询全部含kind=player；getByPlayerId无引用。269项服务端测试、typecheck、lint、build和隔离真实库探针通过，临时数据清理通过。

用户明确确认换账号验收没问题，第9项按真机反馈通过；弱网第2项仍延期、未通过、未豁免。当前线上006仍为原005镜像内容，未发布本地主键及kind修改。完整记录、查询范围与耗时表见《2026-12-10-player-kind-and-account-acceptance.md》。
