# 单金币余额实施合同（2026-12-11）

用户已明确授权单一余额、统一增减、修正旧错误、后台游戏联测。最新范围只考虑同账号单设备；不做多设备离线合并或异地踢号。

## 边界

沿用既有 server/client/admin 三个 codex/user-system-rebuild 工作树，不新建工作树、不切main、不提交/推送。当前未提交代码为基线，精确备份在 work/single-wallet/baseline。保留旧环境设计及原6个客户端dirty文件（config.json、HomeBadgeService、LevelSaveService、PlayerRepository、SevenDaySignWindow、SuccessPlayView），不格式化；确有必要先通知根。子代理不读secrets、不部署/打包、不另派。只部署测试；不清玩家缓存/存档，正式、Apache/SVN进程配置证书认证均不动。

## 唯一余额与统一入口

唯一金币余额 `rebuild_miao_players/p_<playerId>.assets.coins`。活动模型删除 `rewards.sevenSign.coins`、`assets.adminCoinsDelta`、`assets.coinsTarget`，不再返回或合计来源余额。后台DTO用coins，不用totalCoins，携带walletRevision；调金币请求必须额外带expectedWalletRevision，其他资产仍仅expectedRevision。

玩家根部 `wallet={version:2,revision:nonnegativeSafeInt,clientSeq:nonnegativeSafeInt,lastClientReceipt:ClientReceipt|null,legacyImport?:{handledTarget:number,capUncertain?:boolean}|{imported:true}}`。这些是同步元数据/交易记录，不是额外余额。已有assets.adminRevision保留保护后台体力/道具快照。

`ClientReceipt={seq,opId,kind,fingerprint,outcome:'applied'|'rejected',requestedDelta,actualDelta,before,after,revision,createdAt,error?:string,purchase?:{goodsId,packId,count:1,price,businessDate}}`。

唯一WalletService内部入口统一余额校验、构建业务patch和玩家文档CAS；条件含kind/platform、wallet.version、旧revision/clientSeq和读过的业务字段。同一次写余额、版本、业务字段。只有客户端交易推进clientSeq并覆盖lastClientReceipt；签到/后台增减推进revision但保留最近客户端回执。SDK抛错、resolve错误码或CAS失败不得误报成功。不要新建通用金币流水集合或事件平台。保留已有后台审计。

## 协议与去重

游戏资产、签到、进关请求带 `X-Miao-Wallet-Version: 2`。旧POST `/v1/assets/coins` 及无版本的相关游戏请求明确426 `WALLET_CLIENT_UPDATE_REQUIRED`、无副作用；认证错误仍401。资料/榜/存档不顺带改。

新POST `/v1/assets/coins/apply` 接收：

- `{seq,opId,kind:'reward',delta:positiveSafeInt,source:'gameplay'|'bonus'|'ad'|'reward'|'gm'}`，沿用当前客户端计算普通收益的信任边界，不增加来源余额。
- `{seq,opId,kind:'spend',delta:negativeSafeInt,source:'gm'|'spend'}`，通用扣币，不能代替商品资格校验。
- `{seq,opId,kind:'purchase',goodsId:6|7|8|9,expectedPrice,businessDate:'YYYY-MM-DD'}`。
- `{seq:1,opId:'coin-1-legacy-v1',kind:'legacy',legacy:{base:number|null,unsynced:number,coinsTarget?:number}}`，一次升级。

普通opId为`coin-<seq>-<固定nonce>`，前缀必须匹配seq。只有serverSeq+1新执行；=serverSeq且完整意图匹配才回放；较旧序号返回历史冲突及当前快照、绝不再执行；跳号拒绝。失败重试不得重新编号。终结业务拒单（不足/价格变化/限购/日期变化）也原子保存rejected回执并推进seq，避免原拒单后来补币后突然成交；系统错误不推进。

所有携带金币的游戏响应从同一p_快照返回 `{coinProtocol:2,coins,walletRevision,clientSeq,lastClientReceipt,legacyImport?:{available:true}}`，带商店状态 `shopPurchases:{date:string,counts:Record<string,number>}`（缺失表示当前日全0）。完整GET、apply、签到共用钱包投影。apply成功/终结拒单用200+receipt.outcome；结构/认证/协议/顺序冲突用4xx，双方不得猜不同wire。

奖励沿用现有99,999,999数值保护，客户端保存原始收益，不按过时本地余额截掉。服务器按当刻余量截取，实际0到账仍完成操作。消费或后台越界明确拒绝，不静默截断。

## 单设备队列与镜像

每环境/app/platform/playerId独立v2持久状态：confirmedCoins、walletRevision、settledSeq、FIFO、已发头的seq/opId/不可变意图及交付信息。旧v1 key只读保留。首次离线无基线可先存未编号收益，GET后分号，持久化成功后才发；一个sender，一次只发队首。

GET/签到/POST/恢复均用同一采纳函数。serverSeq等于settledSeq时采用更高版本余额并叠pending；高一必须精确匹配持久头的完整回执，先完成交付/拒单，再持久化去头和settledSeq，然后投影剩余项。不能按seq<=server批量清队列。跳多号、同号异义、损坏旧备份保留证据报恢复冲突，不重编号。低版本余额不覆盖新余额，精确回执可独立确认。相同版本余额或游标不一致拒绝重读。

保留首页显示、回前台/联网、首页前台10秒刷新。金币接受下降，去掉Math.max只增、签到累计、偏移和target活跃逻辑。adminRevision继续保护其他资产。所有迟到请求/广告回调核对玩家归属；本局通关/倍率业务防重保留并修正发现的错误，不扩成多设备系统。

## 签到、购物与其他渠道

签到固定请求businessDate，服务端上海日资格，沿用7日奖励表。金币/体力/道具/资格同CAS，金币直接加唯一余额。跨午夜重试旧请求不能自动领新一天；同日重复奖励空，返回当前钱包。

真实金币消费是goods6/7/8/9，价格100/300/500/1000，packId1001/1002/1003/1004，各1包3张，每SKU每日1次、CD0；依据work/single-wallet-shop-catalog.json。服务端可信目录校验报价/日期/资格，同CAS扣币+当日标记+固定pack权益回执。恢复旧代码禁用的这些购买，不改为金币复活。

付费权益服务端确认后交付。客户端已有commitPlayerChange可同一份user写实际卡册、pendingPacks、按walletOwner分键的最后交付序号、次数；本地槽可能跨云账号共享，不能用无owner全局序号。随机抽取仍原算法，落盘成功后才展示，不把卡册搬云。若落卡成功但金币去头失败，重启按owner+seq跳过已交付再完成队列；落卡失败不去头、不发下一号。签到/后台保留lastClientReceipt保障恢复。云购买日次数用服务器状态，跨日延迟收据不污染新一天。

既有广告道具与goods10广告随机金币沿原流程；金币结果入统一队列，不再静默过滤。已开放纯金币通用奖励统一入口；不顺带打开没有服务端资格规则的停用宝箱/渠道。暂不能原子处理的混合本地权益/多资产奖励须在任何写入前明确拒绝，不得部分发或吞金币。GM正负代理统一入口，优先改PlayerService/PlayerRewardService，避免原dirty仓储文件。

## 迁移

旧余额合并一次：old.assets.coins + old.rewards.sevenSign.coins + old.assets.adminCoinsDelta，缺失按0。H=old.coinsTarget??old.coins只作为冻结确认水位，不相加。CAS写单余额、wallet.version2/legacyImport，原子移除三旧货币字段；保留签到资格、其他资产、关卡/资料/原操作记录。已v2重跑不变，新玩家直接v2。脏/越界数据隔离，不clamp。

旧缓存非空base：B=coinsTarget??base，U=unsynced，T=B+U；H>=B只补max(0,T-H)。base=null且归属明确、旧pump从未POST时可补U。签到缓存/后台差额不能再加一次。H<B、身份不明或封顶缺失水位证据不明时保留缓存报核对，不猜。一次import占首号并写永久imported标记，不依赖可覆盖的lastReceipt；先存v2队首再发，丢ACK按原号恢复；切换后新收益只进v2。

根代理负责重新核对真实部署，私有完整备份/dry-run对账，旧写冻结排空后统一切换两测试API/后台并迁移；旧读写不得初始化旧字段。普通玩家只做等值迁移，写联测用专用探针。v2发生写入后不能直接还原旧整档回退，优先前向修复。正式/SVN不动。

## 责任与验收

server负责钱包/DB/CAS/协议/签到/商店/后台/迁移helper及测试；client负责net/startup、PlayerService/Reward/State、shop/addProp和必要调用方/测试；admin负责DTO及单币展示/调整请求。根负责部署迁移、集成和包。接口变化先同步根和对方，不各自猜。

TDD：统一增减/不足、序号重试/异义/跳号、GET已含头及pending尾、旧回复/换号/重启/持久化错误、后台签到并发、封顶0及扣后新收益、签到日期、真实SKU限购/报价/拒单、购包落卡前后崩溃、迁移已确认/部分/未发/未知、SDK错误与字段删除幂等、旧426无写。各仓全套/类型/构建，独立复审，真实CloudBase专用玩家和浏览器对账，实际编译模块与普通微信预览，真机待验须明确。
