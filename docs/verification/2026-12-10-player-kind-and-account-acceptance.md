# 主键改造字段过滤复核、耗时对比与换账号真机

2026-12-10，沿用现有三个codex/user-system-rebuild工作区；未部署本次源码修改。

## 本次实际发现和修复

用户提醒“删索引之后，所有按playerId字段查的地方都加kind:player过滤”。核对时发现当前工作区尚有遗漏：PlayerDoc没有kind字段，登录创建的p_记录也没有kind；3个检查脚本用playerId字段count未过滤。未直接沿用“kind已加”的口头结论。

已补齐PlayerDoc.kind="player"、登录创建与存量读取的kind校验；3个原有脚本字段查询均增加kind。实际接口仍以JWT的playerId派生p_主键读取，没有恢复getByPlayerId。没有修改EnergyService、客户端玩法或恢复/扣减算法。

额外在既有真实库隔离登录探针中加入同playerId的player/identity共存筛选断言，该查询同样带kind。本次最终4处字段查询：

| 文件 | 查询条件 | 用途 |
| --- | --- | --- |
| scripts/check-assets-read.ts:33 | kind=player, playerId | 隔离资产探针的号码占用检查 |
| scripts/check-energy-start.ts:33 | kind=player, playerId | 隔离扣体力探针的号码占用检查 |
| scripts/check-assets-latency.ts:35 | kind=player, playerId, platform=wechat | 隔离耗时探针的号码占用检查 |
| scripts/check-login-identity.ts:70 | kind=player, playerId | 真实库明确验证只返回p_玩家，不返回同号i_映射 |

对src/scripts中的查询AST扫描确认上述4处全部含kind=player，getByPlayerId标识符引用为0。3处动态where过滤分别人工核对：CloudBasePlayers只用_id/资产条件，旧后台玩家列表只含platform/status，独立排行榜只含platform/nickName，不存在隐藏playerId字段过滤。

客户端仅调用HTTP接口，未直接查CloudBase玩家集合。后台前端同样只调用管理HTTP；其服务端旧CloudBasePlayerRepository绑定独立players集合（createPersistence.ts），按id读取；player_profiles、cloud_saves、level_leaderboard也各用独立集合，不与rebuild_miao_players身份映射混用。因此没有向这些独立旧集合盲加kind过滤或改动旧后台业务。

确认范围是这三个工作区和混合集合rebuild_miao_players，不能扩大为所有历史系统已经切换新主键。

## 改前、改后单次GET耗时

已有2026-12-10原始实测，同一GET返回中的Server-Timing与完整响应端到端配对，单位ms。每行分别取两轮同场景的第1个样本，未重新编造数字。

| 场景 | 改前服务端 | 改前端到端 | 改后服务端 | 改后端到端 |
| --- | ---: | ---: | ---: | ---: |
| 普通GET | 86.71 | 92.85 | 70.71 | 75.42 |
| 到期恢复GET | 157.95 | 159.08 | 149.42 | 150.32 |

路径为本地HTTP服务→真实CloudBase测试库，服务端含数据库等待；不是手机或线上HTTPS A/B。改前为哈希主键，改后为p_<playerId>主键，两轮均为主键读；差异包含网络/运行波动，不能认定为命名本身带来的提速，更不能用这个表解释此前5–15秒首包卡顿。

每组5次的中位数：普通GET服务端81.33→72.30、端到端82.22→73.38；到期恢复GET服务端157.95→140.79、端到端159.08→141.41。原始latency-before.json、latency-after.json及本次player-kind-latency-comparison.json保留完整样本。本次kind修复没有改变GET读路径，未把历史样本标成这次重新实测。

## 验证与发布边界

4项回归首先失败：缺玩家kind、3个字段筛选同时选中映射。补齐后通过；新增真实库查询断言后共5项该组回归。当前服务端42文件269项通过，typecheck、lint、build通过。真实库隔离探针检查playerKindFieldQueryExcludesMapping=true、passed=true、cleanup=true；不触碰真实玩家或真实ID计数器。

线上实时核对仍为miao-user-rebuild-test-006、2实例、100%流量，镜像URL仍指向原005镜像。本地主键与本次kind修改未发布，不把源码通过误报为线上新结构生效。本次没有清库、重新打包、发布镜像或部署代码。

## 真机第9项

在请求准备账号A基线后，用户明确回复：“换账号这个我验证了。没问题”。按该项上下文记录卡片3第9项“两账号各扣各”用户真机验收通过，不再强制重复A→B→A。未提供逐账号ID、扣前扣后数字或请求trace，不补造这些细节；也不将当前包的手机结果扩大为尚未部署主键/kind版本的线上验收。

第2项弱网继续按用户安排延期，未通过、未豁免。卡片4未开始。
