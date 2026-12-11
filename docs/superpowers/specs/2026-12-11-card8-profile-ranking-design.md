# 功能卡 8：玩家资料 + 排行榜

> 本卡从"新开一个全区榜"变成"把现成东西接到新用户系统"。核查后拆成三块，后台单拎。
> 微信好友榜**不能原样不动**：新登录把 `Env.token`、`Env.openId` 清空，上报条件直接为 false。

**修订记录**
- v1：初稿，三处事实错误（`app.ts` 现役、资料没上报、好友榜可不动）。
- v2：确认好友榜挪第二 tab、不返回别人 playerId，投影改同步触发。
- v3：按核查重写，拆 8A/8B/8C，后台拆卡片 9。
- v4：修 7 处。①仓储 `upsertScore` 是先读后整条覆盖，并发会旧覆盖新，必须改条件更新；②失败补写不能只靠"关卡变了再同步"；③offset 分页不承诺跨页一致；④关卡显示要封顶可玩上限；⑤资料要补初始化、返回格式、401、反馈口径；⑥删"旧键无法删除"，键名改 `rebuild_miao_level`；⑦产品选择拆成已确认/待确认。
- v5：确认**榜按平台完全分开**、**登录下发 `openId`**；开放数据域条目同步。
- v6：补 `reachedAt` 取存档确认时间、超时后需核对、名次聚合按平台过滤；其中昵称专项补改要求已被v7取消。
- v7（用户确认的轻量方案，2026-12-11）：保留微信好友榜现有昵称头像来源；自建榜接受已有资料，不做昵称专项补改、版本追踪或补偿任务；首次上榜只新增、已有成绩只升不降；openId下发已确认。

## 一、现状（已核对代码）

| 我原来以为 | 实际 |
|---|---|
| `app.ts` 是现役服务 | 启动 `loginApp.ts`，只挂 auth / assets / run / progress，`/v1/profile` 与 admin 全 404 |
| 资料从没上报服务端 | 有 `PlayerProfileService`，走旧 SDK `ZYSDK.user.getProfile` / `saveUserInfo` |
| 好友榜可以原样不动 | 依赖 `Env.token`、`Env.openId`、`canPublishProgress`，新登录三者全空 |
| 排行榜仓储不用改 | **`upsertScore` 是先读后整条 `set`，没有并发保护**，旧成绩能覆盖新成绩 |

**并发问题（本地已复现，非真实云库）**

```
A 读: 无记录 / B 读: 无记录
B 写: 10 关成功
A 写: 20 关成功        ← 正常
另一种交错：
A 读: 旧记录(5关) → B 读: 旧记录(5关)
A 写: 20 关
B 写: 10 关            ← 无条件整条覆盖，最终 10 关，错
```

同时 `set` 会把投影时读到的旧 `nickName`/`avatarUrl` 写回，并发改资料会被成绩写入带回旧值。

**可以复用的**

- 设置窗口、授权按钮、本地缓存、失败补传、资料"本地修改优先 / 旧 GET 不覆盖新 PUT"骨架
- 8 位 ID 显示与复制
- 服务端排序键 `(1000000-level) : reachedAt : playerId`，语义正确（不并发写坏时）
- 微信好友榜开放数据域渲染、前 100 名、滚动、界面

## 二、产品选择：已确认

**已确认（对话中明确）**

- 做全区关卡榜；微信好友榜保留，挪到第二个 tab
- 抖音好友榜本轮不做
- 后台拆成卡片 9，只读
- **榜按平台分开，不混**：微信玩家只看微信榜，抖音玩家只看抖音榜；`platform` 由服务端从 JWT 取，客户端传不了
- 其他平台使用其他全区榜，不混入微信、抖音榜；本卡不提前实现Android/iOS接入
- 好友榜数据键改名为 `rebuild_miao_level`
- **登录响应下发自己的微信 `openId`**，用于好友榜本人识别
- **昵称头像沿用轻量方案**：微信好友榜使用微信当次返回的资料；本人缺少榜单条目时沿用主域资料补一条。自建关卡榜使用服务器已有资料，正常保存资料时顺带更新一次，失败只记日志，不做专项补改

**下发 `openId` 的分寸**

- 只扩展登录结果，**不改原有登录流程**：`AuthClient.LoginResult` 增加字段、身份缓存同步、登录失败时清理
- 身份变更事件照旧触发，不新增第二条身份通路
- **不恢复旧 SDK 登录链路**，用户资料仍走 8A 的新接口
- 抖音登录响应不返回 `openId`

## 三、8A 玩家资料

### 3.1 服务端

`loginApp` 注册：

```
GET /v1/profile   → { exists, nickName, avatarUrl, updatedAt }
PUT /v1/profile   → { exists: true, nickName, avatarUrl, updatedAt }
body: { nickName, avatarUrl }
```

- 认证用 `assetIdentity`（JWT），不碰旧 session
- 校验沿用 `validatePlayerProfile`
- **只写 `player_profile` 的资料字段**，不碰 `assets`、`progress`、`rewards`
- `PUT` 成功后顺带更新一次自建榜资料，失败只记日志，不影响资料保存成功；不增加昵称专项重试、对账或补偿任务

### 3.2 客户端

不只是把两个请求换掉：

1. **初始化**：`PlayerProfileService` 增加 `bind({ playerId, jwt })`；登录成功先 `bind` 再 `refresh()`。当前未初始化时 `refresh()` 直接 `return`，只调 refresh 等于没调
2. **返回格式统一**：新 Client 返回裸对象；旧代码里所有 `response.code !== 0` / `response.data` 的读取点要一起改，两边必须同一套
3. **超时与 401**：走新 JWT 的超时与重登逻辑（参照 `AssetsClient`），**不能重新认证旧 SDK**
4. **反馈口径**：后台重试保持静默；玩家主动点授权后，成功静默刷新，失败保留本地值并提示一次「已保留，稍后同步」，与现有窗口行为一致
5. 保留原有 `generation` 校验、`_localProfile` 排队、"旧 GET 不覆盖新 PUT"

### 3.3 验收（8A）

1. 新账号登录，云端无资料时显示默认昵称头像
2. 授权后 `PUT` 成功，重进游戏资料还在
3. 微信好友榜沿用微信返回的昵称头像；自建榜使用服务器已有资料，不要求改名后立即一致
4. 断网授权：本地立即生效，联网后自动补传
5. 连续改两次昵称，以最后一次为准
6. `GET` 期间改昵称，旧回包不覆盖新值
7. 资料保存不动金币、体力、进度
8. 401 后重登再重试成功

## 四、8B 微信好友榜

### 4.1 四处改动

| 项 | 现状 | 改成 |
|---|---|---|
| 本人识别 | `Env.openId \|\| cachedOpenId`，新登录两者为空 | 依赖登录下发 `openId`（**已确认**）；不改比对方式 |
| 上报许可 | 依赖 `backgroundAccountService.canPublishProgress`，恒 false | 直接判断新登录态：JWT + `playerId` + `openId` + 本地玩家就绪 |
| 上报口径 | `userController.level` | `min(highestClearedLevel + 1, 可玩上限)` |
| 数据键 | `"level"` | `rebuild_miao_level` |

- `backgroundAccountService` 保持不动，不再作为好友榜前置
- `WechatFriendLeaderboardView` 渲染与界面不改
- 好友列表昵称头像继续取微信`getFriendCloudStorage`返回值；本人没有条目时，沿用主域传入的本人资料补一条，不接自建榜昵称补改
- 旧键数据：`wx.removeUserCloudStorage` 可以删**自己**的键 <RichMediaReference>["https://github.com/wechat-miniprogram/minigame-api-typings/blob/master/types/wx/lib.wx.api.d.ts"]</RichMediaReference>，但本卡不做清理，新版本直接不读旧键即可

### 4.2 失败补报（不能只靠"关卡变了"）

- 记录**最后一次上报成功**的关卡值 `lastPublishedLevel`
- 上报成功才更新 `lastPublishedLevel`；失败记为未完成
- 触发点：存档同步成功、打开好友榜页、恢复联网
- 判断依据是"当前值 ≠ 最后成功值"，**同关卡的后续请求也能补**
- 同值且已成功才跳过

### 4.3 验收（8B）

1. 微信真机本人出现在好友榜并高亮
2. 好友成绩、前 100 名、滚动正常
3. 新账号第一次通关后上榜，数字 = 当前可进入关卡
4. 旧键数据不出现在新键榜单
5. 断网通关、恢复联网补报成功
6. **上报失败后不再通关，打开榜单页能补上**
7. 非微信不显示好友榜、不报错

## 五、8C 全区关卡榜

### 5.1 接口

```
GET /v1/leaderboard/level?offset=0&limit=20
resp: {
  entries: [{ rank, level, nickName, avatarUrl, reachedAt, isSelf }],
  self: { rank, level, reachedAt } | null
}
```

- **`platform` 从 JWT 取，固定过滤**：微信玩家只查 `wechat`，抖音玩家只查 `douyin`。不接受客户端传平台，避免查出别人的榜
- `limit` 默认 20、最大 50
- 不返回别人 `playerId`，只给 `isSelf`
- `self` 单独查 + 一次 count，同样带平台过滤

### 5.2 轻量正确性约束

只保留成绩、时间及分榜的必要保证，使用数据库新增/条件更新，不增加排行榜专用队列、锁服务或昵称补偿机制。

| # | 要求 | 实现要点 |
|---|---|---|
| 1 | 已有成绩只升不降 | 首次只新增；已有记录条件更新，旧成绩或重复请求不改低关卡 |
| 2 | 补上榜不改晚到达时间 | `reachedAt` 取**存档确认时间** `saveUpdatedAt`，不是补写时刻；同关卡保留原时间 |
| 3 | 超时不等于没成功 | 补写前先读现状核对；值相同视为已成功，不重复改时间 |
| 4 | 名次按平台独立计算 | 列表、`self`、`count`、聚合**全部带相同榜单范围过滤**，微信第 1 就是第 1 |

**第 1 条为什么这样成立**

- 正常客户端同时请求并不常见，但超时重试时前一条请求可能尚未结束
- 已有20关，收到10关或重复20关时直接保留现状；已有10关，收到20关才尝试条件更新
- 两个请求同时读到旧值，一个条件更新成功，另一个重读后按同一规则处理；首次创建冲突也重读，不覆盖已有文档

### 5.3 仓储修复（必改）

`upsertScore` 改成条件更新：

```
for attempt 1..3:
  current = findByPlayerId
  if current && current.level >= cmd.level: return current   // 不降级，同关卡不改原时间
  entry = 计算：reachedAt = cmd.updatedAt
  if !current:
     try:
        collection.add({ _id: playerId, ...entry })  // 只新增，含现有昵称头像
        return entry
     catch error:
        if duplicate key: continue                 // 已有记录，重读后处理
        throw error
  r = where({ _id, level: current.level, scoreUpdatedAt: current.scoreUpdatedAt, updatedAt: current.updatedAt })
        .update({ level, reachedAt, scoreUpdatedAt, updatedAt, sortKey })   // 不写 nickName/avatarUrl
  if r.updated === 1: return entry
  // 冲突则重读重算
throw LEADERBOARD_CONFLICT
```

- `cmd.updatedAt` 必须是**存档确认时间 `saveUpdatedAt`**，不是 `Date.now()`；否则补写会把 `reachedAt` 改晚
- **更新时绝不写 `nickName`/`avatarUrl`**，资料只由 `updateProfile` 维护，避免成绩写入带回旧昵称
- 正常资料保存时调用一次`updateProfile`即可；更新失败不追加昵称补偿任务，也不在打开榜单时检查资料是否过期
- `platform` 校验要接受 `douyin`
- 投影接新 `PlayersStore`，不再依赖旧玩家查询

**名次聚合必须带平台过滤**

当前 `withGlobalRanks()` 里的 `count` 与 `bucket` 聚合**没有 platform 条件**，按平台过滤列表后名次会算上其他平台的人。必须：

- 把平台过滤条件一路传进 `withGlobalRanks`
- `count`/`aggregate.match` 都带 `platform`
- `self` 的 count 同样只数本平台

### 5.4 投影、补写与超时

- `syncProgress(playerId, highestClearedLevel, saveUpdatedAt)`
- `level = min(highestClearedLevel + 1, 可玩上限)`
- **可玩上限默认 150**（与客户端 `CAMPAIGN.lastPlayableLevel` 对齐；配置改动要两边同步）
- 通关 150 后显示 150，不显示 151
- 判断依据是"榜上当前值 ≠ 目标值"，**不按"关卡数变了"判断**；写失败不记已完成
- 成绩投影触发点：存档同步成功、打开全区榜、登录成功；资料更新成功只顺带更新一次榜单资料
- **打开榜单只核对成绩**，目标关卡更高时补写；不比较或补改昵称头像
- 接口额外等待上限 **300ms**：超时结束等待，结果未知，后续触发时重读核对；不假设数据库操作已取消
- **超时后服务端可能已经写成功**：下次补写先读现状，值一致就当已完成，不重复改 `reachedAt`
- 不启用 30 秒全库轮询

### 5.5 分页口径（降级承诺）

- **单次加载期间数据不变时**，分页正确
- 刷新时清掉旧分页，从第一页重新加载
- **不承诺**跨页严格一致：加载期间有人升降名次，允许短暂重复或空缺
- 要做到严格一致需要固定榜单快照，工作量明显增加，本卡不做

### 5.6 客户端

- 关卡榜接服务端，进页请求第一页，滚到底加载下一页
- 前三名 `gold/silver/bronze`，其余 `normal`
- 自己不在当前页时底部固定一行显示 `self`
- 加载失败 toast「请检查网络情况」，保留上次数据
- 好友榜 tab 复用 `challengeTabButton` 位置

### 5.7 验收（8C）

1. 排序：关卡高的在前；同关卡 `reachedAt` 早的在前
2. 通关后数字 = 当前可进入关卡
3. 通关 150 后显示 150，不显示 151
4. 从未通关显示第 1 关
5. `self` 名次与榜单一致
6. 自己不在前 20 时底部仍能看到自己
7. 数据不变时翻页无重复无空缺
8. 好友榜使用微信返回资料，自建榜显示已有资料或默认值
9. `PUT /v1/profile` 正常顺带更新成功时自建榜资料可更新；榜单更新失败不影响资料保存，不要求后续打开榜单补改
10. 同关卡反复同步名次不变
11. **榜单写入失败后不再通关，打开榜单页能补上**
12. 微信好友榜 tab 正常；非微信不显示
13. **平台隔离**：微信账号看到的榜里没有抖音玩家，反之亦然；`self` 也只在自己平台内排名
14. 客户端传 `platform` 参数无效，服务端只认 JWT
15. **并发交错**：10 关与 20 关同时上报，10 关最后完成 → 榜上最终是 20 关
16. **补上榜不改时间**：下午 1 点云存档确认、1 点 10 分榜单才写成功，名次仍按 1 点排，不因晚写排到后面
17. **超时后已成功**：请求超时但服务端已写入，再次补写不重复改值、不改 `reachedAt`
18. **名次不受他平台影响**：微信第 1 名显示 1，不因抖音有 10 个更高成绩变成 11

## 六、文件级实施清单

**服务端**

| 文件 | 动作 |
|---|---|
| `src/routes/profileRoutes.ts` | 新建，GET/PUT `/v1/profile` |
| `src/routes/leaderboardRoutes.ts` | 新建，`GET /v1/leaderboard/level` |
| `src/loginApp.ts` | 注册两组路由 |
| `src/domain/profile/PlayerProfileService.ts` | 认证换 `assetIdentity`，`put` 后顺带更新一次自建榜资料，失败只记日志 |
| `src/domain/leaderboard/LevelLeaderboardProjector.ts` | 新增 `syncProgress`；接新 `PlayersStore` |
| **`src/infrastructure/repositories/CloudBaseLevelLeaderboardRepository.ts`** | **必改**：首次只新增、成绩只升不降、条件更新、更新成绩不写昵称头像、接受 `douyin`、平台内名次 |
| `src/routes/progressRoutes.ts` | `sync` 成功后投影，300ms 上限 |
| `src/routes/authRoutes.ts` | 登录响应加 `openId`（仅微信），不改其余字段 |
| `PlayerProfileValidation.ts` | 不改 |

**客户端**

| 文件 | 动作 |
|---|---|
| `net/LeaderboardClient.ts` | 新建，参照 `AssetsClient` 鉴权与超时 |
| `game/features/player/PlayerProfileService.ts` | 换传输层、加 `bind`、统一返回格式、401 走新 JWT |
| `bootstrap/startup/LoginStartup.ts` | 登录后 `bind` 资料服务；写 `Env.openId` |
| `AuthClient` | 扩 `LoginResult` 加 `openId`、身份缓存、登录失败清理；身份变更事件照旧 |
| `game/features/leaderboard/WechatFriendLeaderboard.ts` | 本人识别、上报许可、口径、键名 |
| 开放数据域子包 | 读取键改 `rebuild_miao_level` |
| `game/view/activity/ranking/RankingActivity.ts` | 关卡榜接服务端；好友榜换 tab |
| `RankingMockData.ts` | 只留非微信预览兜底 |

**顺序**：8A 资料 → 8C 全区榜（含仓储并发修复）→ 8B 好友榜。

## 七、已知并接受的取舍

- 榜单近实时，随存档同步更新；投影失败靠下一次触发补
- 存档接口为投影最多额外等待300ms；超时只是结束等待，后台写入仍可能成功，下次按现状核对
- 分页不承诺跨页一致
- 可玩上限写死 150，配置改动要两边同步
- **在线通关**：`reachedAt` = 存档确认时间，榜写晚多少都不影响名次
- **离线通关**：存档本身是联网后才确认的，`reachedAt` 只能是联网时间，不是真实离线时刻；这一条只对离线场景成立
- 只展示当前可进入关卡与到达时间，不展示步数、用时、连胜
- **微信与抖音两个榜完全分开**，同一平台内才互相可见；两边数字没有可比性
- 其他平台归其他全区榜，不混入微信、抖音榜；原生接入留待后续
- 不返回别人 `playerId`
- 昵称头像拒绝授权用默认值
- 微信好友榜保留微信返回的昵称头像来源；自建榜接受已有资料可能较旧，不做昵称专项补改、版本追踪或补偿任务

## 八、与其它卡的关系

- 依赖卡片 1 的 JWT
- 依赖卡片 5 的 `highestClearedLevel`
- 8A 只写资料字段
- 后台另开卡片 9

## 九、后台为什么单拎

- `/admin/v1/*` 全部 404，要挂新服务
- 新玩家文档 `p_<8位ID>`、`kind: "player"`，旧查询按 `id`
- 平台值旧 `bytedance`、新 `douyin`
- 详情页要展示分账后总金币（普通 + 签到）、体力、道具、最高通关
- 回滚、改资产、封禁都依赖旧结构；封禁在新登录与资产接口里没有判定
- 卡片 9 只做只读，写操作与封禁生效范围另议
