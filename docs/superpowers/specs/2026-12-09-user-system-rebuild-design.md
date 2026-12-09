# 用户系统重构总规则与第一阶段登录规格

日期：2026-12-09。状态：用户已授权并实施功能卡 1；代码、自动测试和 CloudBase 集成验证已交付，独立测试服务已部署，微信真机验收待执行。卡片 2 未开始。

**当前有效规格：第 6 节功能卡 1。微信与抖音账号独立、不互通；本轮不做同设备换号专项处理。原微信单平台草案及外部示例中的错误已被本节定稿取代。**

## 1. 用户已确定的边界

- 保留 Cocos Creator + TypeScript、Fastify + Node、CloudBase、Vue 后台。
- 多平台是当前重构的前提：目前为微信小游戏、抖音小游戏；后续考虑 Android（含 APK）、iOS 等原生平台。微信不是唯一目标，抖音不是未来才考虑的平台。
- 用户已明确：微信、抖音是独立平台，分别是两个不同账号，不互通。两平台账号及其资产、存档隔离，不合并、不绑定、不做跨平台迁移；即使同一人使用两平台，也分别处理。Android/iOS 的具体账号规则留待原生接入时确定。
- 处于开发阶段，旧正式服 playerId、存档及其关联均可放弃。新系统不兼容旧档，不做 previousPlayerId、迁移链、补发或新旧协议双写。
- 不再往旧 system 叠加本轮重构。旧工作区只作为参考；其中尚未合并的玩法、编辑器和美术改动保留，后续按需要单独引入。
- 每次只实现一个可验收功能，真机验收通过后才进入下一个功能。
- 本次放弃兼容不等于执行删库。本轮没有云端删除、部署或账号重置任务。

## 2. 方案与选择

考虑过：继续修补 system；保留技术栈及 CloudBase、独立重写用户核心；换 MySQL 同时重写。

用户选择：独立重写用户核心，保留 CloudBase。继续修补难以消除现有协调器和事务协议；同时迁数据库会增加与当前目的无关的工作。

不以接口数量、表数量或代码行数单独证明复杂度。默认一项功能只做必要接口与数据，不为达到数量指标合并不同职责。

## 3. 工作区与基线

三个仓库分支统一为 codex/user-system-rebuild，各自采用独立工作区：

| 仓库 | 起点 | 独立目录 |
| --- | --- | --- |
| 客户端 | main e5534f8309a4019ce469fb1e12079750e225f3b5 | /Users/sj/.codex/worktrees/miao-user-rebuild-client/miao-economy-v2-client |
| 后端 | main fcf87d8631b0f09393e213a902586db51cf825b5 | /Users/sj/.codex/worktrees/miao-user-rebuild-server/miao-economy-v2-server |
| 后台 | main 567475a8d0d977fb69473bcbd537a128a76caceb | /Users/sj/.codex/worktrees/miao-user-rebuild-admin/miao-economy-v2-admin |

这些起点不含 system 用户钱包改造提交，但仍带有更早的登录/存档实现。新工作区不是空项目；第一阶段必须切断新登录与旧账号恢复、旧云档及旧钱包入口的调用关系，不能把旧链路包装一下继续使用。

后台先预留分支，第一阶段不修改后台产品功能。playerId 沿用用户要求的8位数字，后台功能仍留待后续接入。

## 4. 总规则

1. 登录只确认当前平台身份并发业务凭证，不初始化资产、不恢复云档、不参与棋盘恢复；平台登录和凭证校验与共用业务逻辑分开。
2. 资产写入需要防重复与原子更新；不建设全业务通用的 ACK、取消、补偿和历史归档框架。
3. 界面必须及时响应并允许退出、重试。网络未知不自动视为扣款成功、领奖成功或可以无限消费。
4. 允许返回当前余额或快照，业务需要时返回变化说明；不规定所有接口只能返回 delta。
5. 防重复以账号和业务操作为边界。数据库事务、唯一标识或条件更新只用于具体需要，不复制旧 rootRevision / sessionEpoch 协议。
6. 普通体力、道具、棋盘、金币的最终权威与离线额度，在对应功能实施前单独定规格。第一阶段不借登录改造决定这些规则。
7. 不把数据库选型、所有协调器重写、管理员重做与一个功能捆绑交付。
8. 共用用户、资产与存档业务不得写死 wx、微信 openid 或微信云托管专属身份来源。微信、抖音通过各自平台适配接入；Android/iOS 接入方式在开发原生版本时具体确定，不提前构建完整账号绑定体系。
9. 身份唯一性与授权必须包含平台及应用边界；不能仅按 openid 字面值、昵称等匹配玩家。微信凭证不能访问抖音账号，抖音凭证不能访问微信账号；本地存储和云端数据归属遵循同样隔离边界。共用业务代码不表示共用账号。

## 5. 分阶段推进

| 顺序 | 功能 | 本阶段交付 |
| --- | --- | --- |
| 1 | 登录与身份 | 第 6 节已定稿；微信真机验收，抖音适配与契约测试，明确未真机验收 |
| 2 | 初始资产与资产读取 | 确定初始值、资产归属、查询和本地展示规则 |
| 3 | 开局与体力 | 确定扣除、自然恢复、离线开局边界 |
| 4 | 通关与奖励 | 防重复结算，已玩进度与发奖分别定义 |
| 5 | 云存档 | 仅同步明确归属的数据，定义换设备冲突规则 |
| 6 | 广告与抽奖 | 看完广告的上报、一次性核销、随机结果与失败反馈 |
| 7 | 签到及其他领奖 | 按实际活动逐项接入，不一次实现全部活动 |
| 8 | 排行榜、资料及后台适配 | 按新身份和数据结构接入 |

此顺序是路线图，不是后续功能的已批准设计。不承诺固定一到两周；按每项实际真机结果估计。涉及身份的在线功能有必要依赖，不能承诺任何功能失败都不影响其他功能。

## 6. 功能卡 1/8：登录与身份（评审定稿）

本节取代原微信单平台草案及外部建议中的示例错误。用户已确认定稿并明确要求实施；实现与验收记录见 docs/verification/功能卡1登录身份验收-20261209.md。

### 目标与平台范围

玩家首次获得稳定身份，后续登录回到相同 playerId。微信、抖音分别是独立账号，资产与进度不互通、不合并。当前交付两个 provider 和两个客户端适配；本卡只进行微信真机验收，抖音必须明确标记“适配与契约测试交付，真机未验收”。未来 Android APK、iOS 保留平台适配入口，不在本卡实现。

微信原生 storage 按微信用户隔离，A 不能读取 B 的原生 storage 数据。不能以“A 会读到 B 的本地 token”作为本卡的风险假设。按用户明确缩减的范围，同设备切换微信账号不列为本轮专项功能或验收门槛，不为此添加切号状态机、迁移或恢复逻辑。

### 一个业务接口

POST /v1/auth/login，JSON 请求为 {platform: "wechat" | "douyin", code: string}。

200 JSON 响应为 {token: string, playerId: string, platform: "wechat" | "douyin", expiresAt: number, isNew: boolean}。expiresAt 是毫秒时间戳，与 JWT exp 对应；不返回 openId、session_key 或密钥。此接口直接采用本功能卡的响应格式，客户端在 AuthClient 内处理，不为此改造全部旧请求库。

错误响应为 {code: string}：

| 情况 | HTTP / code |
| --- | --- |
| 平台不支持 | 400 PLATFORM_INVALID |
| code 缺失、类型错误、去空白后为空，或平台明确判定 code 无效/过期/已使用 | 401 AUTH_CODE_INVALID |
| 平台成功响应但没有有效 openId | 401 AUTH_NO_IDENTITY |
| 平台超时、网络异常、平台系统故障、密钥或 appId 配置错误、数据库异常 | 500 INTERNAL |

请求体须先做基本类型校验，不能对 null/非对象直接读取属性造成异常。明确错误分类不等于把所有 IdentityError 都映射成 401；只有已识别的 code 错误属于 AUTH_CODE_INVALID，其余按真实类别处理。日志记录原因与平台，不输出 code、secret、token、session_key 或带密钥的请求 URL。

### 两个 provider

接口 IdentityProvider：platform: "wechat" | "douyin"；resolve(code: string): Promise<{openId: string}>。

- 微信：服务端 GET https://api.weixin.qq.com/sns/jscode2session，参数 appid、secret、js_code、grant_type=authorization_code。成功响应允许不带 errcode；仅当 errcode 存在且非 0 时按错误号分类。不能用 undefined !== 0 拒绝正常登录。
- 抖音小游戏：服务端 GET https://minigame.zijieapi.com/mgplatform/api/apps/jscode2session，参数 appid、secret、code。读取顶层 error、openid、session_key，不混用小程序的 err_no / data.openid 格式；error 非 0 时按具体错误号分类，响应格式异常不能当成功。
- 只支持非匿名 code，不接 anonymous_code，不做匿名转正。
- 首版不使用 x-wx-openid 或其他平台身份 header。两个 provider 均可通过普通 HTTP 请求使用，不依赖微信云托管私有入口。
- WX_APPID、WX_SECRET、TT_APPID、TT_SECRET、JWT_SECRET 从环境变量读取，不写入源码。调用某平台前必须具备该平台配置；缺失配置不能转成 code 无效，也不能回退到其他平台身份。
- session_key 不下发、不落库；本卡后续逻辑不使用它。

### 一个身份集合与注册

逻辑集合为 players；开发环境物理集合采用 rebuild_miao_players，与旧数据隔离。玩家记录字段为：_id、playerId、platform、appId、openId、createdAt、lastLoginAt。playerId 是真正的8位数字玩家主ID，响应、JWT、缓存与UI使用同一个值。

**创建时必须保存 openId**，不能一边漏存它，一边在并发重读时比较 doc.openId。

_id 复用 hashPlatformIdentity 的 JSON 数组编码和完整 SHA-256 hex 算法，仅作内部身份定位与去重键。真正playerId全局唯一、8位纯数字字符串，重登不变。10000001按用户要求预留，不自动认领；普通账号从10000002开始。微信与抖音共用分号器，账号仍各自独立。同集合内保留文档_player_id_counter，通过数据库条件更新竞争分号；允许失败跳号，绝不回收重用，不突破99999999，不建额外集合或接口。

仓储最小接口：getById(identityDocId) 返回身份记录或 undefined；create(record) 必须只创建、不覆盖；updateLastLogin(identityDocId, time) 只更新 lastLoginAt。allocatePlayerId分配唯一数字号；assignPlayerIdIfMissing只给本轮旧测试身份补号一次，不改已有数字号，不迁移存档。

注册规则：

1. 正常查询按适配器提取实际记录（现有 SDK 成功结果为 data 数组）。缺失文档若抛 DOCUMENT_NOT_FOUND，仅将其转换为空；权限、网络、集合缺失等其他错误必须失败。getById 可以统一此行为，不在业务层重复 SDK 细节。
2. 没有记录时 create 一次，成功则 isNew=true。不能使用覆盖写或 upsert 重置已有身份。
3. 创建失败仅在确认是重复主键/唯一冲突时重读，其他错误失败；重读后核对 platform、appId、openId 一致才发 token，否则失败。isDuplicateKey 必须按真实 CloudBase 错误形状实现和验证。
4. 已有记录同样核对身份，isNew=false，仅更新 lastLoginAt。最后登录时间也在并发重读成功后更新，不覆盖 createdAt。
5. 不初始化金币、体力、道具；不增加登录计数器、session 集合或资产操作流水。

### 一种 JWT

使用支持当前 Fastify 版本的 @fastify/jwt，七天有效，固定并验证签名算法与过期时间。载荷至少包含 playerId、platform；后续业务身份取自验签后的 Bearer token，不取客户端自报 playerId 或平台身份 header。

不做 refreshToken、玩家 session 表、sessionEpoch、deviceInstallId、previousPlayerId、unionId、accountKey、单设备接管、吊销框架或账号绑定。

### 客户端登录与离线行为

- PlatformLogin 提供微信 wx.login、抖音 tt.login 两个实现，统一返回非空 code；每次尝试取新 code，不缓存、不重放已提交 code。
- PlatformStorage 封装相应平台原生存储；凭据按开发环境、平台和应用区分，保存 token、playerId、platform、expiresAt。不建设多账号索引、旧档认领或迁移链。
- 每次冷启动在后台发起登录，不挡首页，不加登录遮罩；成功后本次运行复用结果。缓存只用于离线展示，不因为缓存 token 尚未过期就跳过本次登录；此选择是统一登录策略，不再以微信本地缓存跨账号可读作为理由。
- 同轮并发调用共享一个 inflight Promise。初次失败最多重试两次，每次重新执行平台 login。整个后台登录任务（含重试）总期限 8 秒；重试不得重新计算总期限，不足时间则结束为离线。只做有限重试，不加常驻轮询。
- 凭据仅在当前登录任务成功后保存；超时后的迟到响应不能恢复在线状态或覆盖更新结果。用简单请求序号/归属检查即可，不引入登录状态机类或设备 epoch。
- 首次断网仍进入首页，以本地未登录状态提示“当前离线”；不伪造 playerId，不上传数据。不将未登录期间数据自动灌入云端账号。
- 登录成功只记录身份，不拉资产、不恢复云档、不触发旧钱包/经济/账号恢复流程；不切场或覆盖正在玩的棋盘。身份存储与本地数据隔离只允许做必要接入。
- 不做全局 401 拦截器、resume、多层恢复协调器。未来业务遇到凭证失效时的接入在对应卡片定义，不在此卡提前实现。

### 验收：七条全部通过

按用户明确“不考虑同设备换账号”的范围，原换号专项用例调整为恢复网络重登及同账号重复重启。只记录实际证据，不能用自动测试代替微信真机结果。

| # | 场景 | 方式 | 通过标准 |
| --- | --- | --- | --- |
| 1 | 全新微信身份首次进入 | 微信真机 + 云端记录核对 | isNew=true、platform=wechat、获得有效凭据，一条身份记录 |
| 2 | 同账号杀进程重进 | 微信真机 | playerId 不变、isNew=false |
| 3 | 无本地缓存首次断网冷启动 | 微信真机 | 可进首页，离线/未登录提示，没有假 playerId，无上传或错误弹窗 |
| 4 | 同一平台身份并发注册 | 自动测试 + 真实 CloudBase 集成验证 | 两次成功返回同一 playerId、只创建一条记录、不覆盖 createdAt |
| 5 | 登录失败后恢复网络，重新进入或主动重试 | 微信真机 | 用新 code 登录成功，回到原 playerId，不因之前失败创建另一个身份 |
| 6 | 本地 token 损坏或过期后冷启动 | 微信真机 | 后台重新登录成功，playerId 不变，首页可用 |
| 7 | 同机同微信号连续重启五次 | 微信真机 | 五次 playerId 一致，无重复身份记录 |

第 4 条不能用“手机连点”或内存 Map 代替：真实 CloudBase 集成验证必须记录空文档错误形状、重复 _id 创建的错误形状、isMissingDocument / isDuplicateKey 的识别结果。

必要自动测试另外覆盖：两平台相同 openId 不能合并；微信成功无 errcode；抖音小游戏真实响应格式；code 错误与密钥/平台/网络错误分类；数据库故障不能当新用户；并发重读身份核对；每次重试新 code；八秒总期限；迟到响应不生效；JWT 篡改和过期拒绝；新登录没有调用旧云档、钱包或恢复流程。

抖音本轮注明“适配与契约测试交付，真机未验收”，不能宣称抖音真机通过。七条本卡验收及真实 CloudBase 集成验证完成前，不开始卡片 2。

### 交付与范围

后端：src/auth/IdentityProvider.ts、wechatProvider.ts、douyinProvider.ts；src/routes/authRoutes.ts；src/db/players.ts；@fastify/jwt 注册与环境配置；provider、路由、仓储和集成验证。

客户端：creator/assets/scripts/net/AuthClient.ts；creator/assets/scripts/platform/PlatformLogin.ts、PlatformStorage.ts；启动入口最小并行接入。实际文件位置在实施计划中与现有目录核对，不为路径重组整个项目。

文档：七条逐项记录通过/不通过/未执行及证据，CloudBase 集成验证单独记录，抖音明确未真机验收。未执行不能写成通过。

不改 game/features/economy，不重做切场、存档、UI；只允许离线提示、身份存储隔离和切断旧登录副作用所必需的接入。后台本卡不改功能。无旧数据兼容、资产初始化、广告、领奖、商城、排行榜或跨平台账号合并。

## 7. 开发验证环境

新命名约定：本地 namespace miao-travel-rebuild-dev，数据库集合前缀 rebuild_miao_，后续微信测试服务建议 miao-user-rebuild-test，后续好友键 rebuild_miao_level。经用户批准，已创建独立服务 miao-user-rebuild-test（副本 0–1）及身份集合 rebuild_miao_players；旧服务与旧集合未迁移或删除。

发布前以实际环境检查确认配置，缺失时失败，不自动退回旧 QA 或正式集合。允许放弃旧数据，但没有必要先删除旧数据来证明新系统能工作。

本卡已按实施计划交付登录代码与独立测试服务；手机未执行的用例不得记通过，达到验收门槛前不开始卡片 2。抖音仅适配及契约测试交付，未真机验收。
