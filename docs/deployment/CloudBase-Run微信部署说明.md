# CloudBase Run 微信后端部署说明

日期：2026-09-16（常驻实例策略2026-12-10更新）

## 1. 部署目标

- CloudBase 环境：使用微信环境对应的现有环境 ID。
- 服务名：`miao-travel-wechat`。
- 容器端口：`3000`。
- 访问策略：`PUBLIC,MINIAPP`；公网仅用于运维测试，微信小游戏通过 `wx.cloud.callContainer` 调用。
- 最小副本数：`2`，全天常驻，禁止因无流量缩容到 0。
- 最大副本数：至少`2`，实际上限按容量验收调整；夜间不降低常驻下限。

## 2. 首次部署推荐流程

首次部署优先使用 CloudBase 控制台的“云函数/托管”创建服务，因为创建页面可以同时配置环境变量，避免先发布一个缺少 Secret、无法启动的版本。

1. 进入目标 CloudBase 环境，选择“云函数/托管”。
2. 新建容器型服务，服务名填写 `miao-travel-wechat`。
3. 选择本地代码/文件夹上传，代码目录选择本仓库根目录；Dockerfile 路径为根目录的 `Dockerfile`。
4. 服务端口填写 `3000`，访问类型同时启用公网访问和小程序/小游戏调用。
5. 最小实例数填 `2`，最大实例数填 `2`（或经容量验收的更高值）；不配置夜间缩到 0。
6. 按下表配置环境变量。Secret 只在控制台填写，不复制到部署包、Git、构建日志或截图。
7. 发布后先访问 `/health`，再执行真实 `wx.login` 联调。

## 3. 云端环境变量

| 变量 | 云端值/要求 |
|---|---|
| `NODE_ENV` | `production` |
| `HOST` | 必须是 `0.0.0.0`，不能沿用本地的 `127.0.0.1` |
| `PORT` | `3000`，并与服务端口一致 |
| `PLATFORM` | `wechat` |
| `APP_ID` | 微信小游戏 AppId |
| `APP_SECRET` | 微信小游戏最新 AppSecret，使用 Secret 管理 |
| `LOG_LEVEL` | 首版使用 `info` |
| `PERSISTENCE_DRIVER` | `cloudbase-http` |
| `CLOUDBASE_ENV_ID` | 目标 CloudBase 环境 ID |
| `CLOUDBASE_REGION` | 当前环境使用 `ap-shanghai` |
| `CLOUDBASE_API_KEY` / `CLOUDBASE_APIKEY` / `TCB_API_KEY` | 服务端 API Key，三者只需一个；优先使用控制台“API Key 设置”的托管注入变量名 |
| `CLOUDBASE_DATABASE_INSTANCE` | `(default)` |
| `CLOUDBASE_DATABASE_NAME` | `(default)` |
| `COS_SECRET_ID` | 腾讯云 API 密钥 ID，使用 Secret 管理 |
| `COS_SECRET_KEY` | 腾讯云 API 密钥 Key，使用 Secret 管理 |
| `COS_BUCKET` | `miao-1487859276` |
| `COS_REGION` | `ap-guangzhou` |
| `COS_PUBLIC_BASE_URL` | `https://cdn.sujiegame.com`，只填 CDN 根域名，不追加目录 |

聊天中曾出现过 AppSecret。正式上线前先在微信公众平台轮换，再把新值写入 CloudBase Secret；旧值不得继续用于正式环境。

## 4. 后续 CLI 更新

完成一次 CLI 登录：

```bash
npx -y -p @cloudbase/cli@3.8.2 tcb login
```

首次服务和 Secret 已在控制台创建后，可从仓库根目录更新代码：

```bash
npx -y -p @cloudbase/cli@3.8.2 tcb cloudrun deploy \
  --env-id <CLOUDBASE_ENV_ID> \
  --service-name miao-travel-wechat \
  --source . \
  --port 3000 \
  --min-num 2 \
  --max-num 2 \
  --open-access-types PUBLIC,MINIAPP \
  --wait
```

不要使用 `--force` 跳过首次确认；先核对环境、服务名、端口、访问策略和副本数。禁止只填 `PUBLIC`，否则公网健康检查正常但 `wx.cloud.callContainer` 会返回 `SERVICE_FORBIDDEN`。

## 5. 上线验收

1. 默认域名的 `GET /health` 返回 HTTP 200，响应中 `environment=production`、`platform=wechat`、`persistence=cloudbase-http`。
2. 将 HTTPS 域名加入微信小游戏 request 合法域名，并同步到前端生产 `baseUrl`。
3. 用新鲜的 `wx.login` code 请求 `POST /v1/auth/platform-login`；code 不得写入日志或验收文档。
4. 同一微信账号连续登录两次，playerId 相同，第二次 `isNew=false`。
5. CloudBase `players`、`sessions` 中不存在明文 openid、unionid、token、AppSecret 或 API Key。
6. 确认实际就绪实例至少 2 个，空闲10/30/60分钟后不缩到 0；单独记录首包服务端和端到端耗时。新实例就绪后再接入流量，不以游客降级代替本项验收。

注意：CloudBase 按文档 ID 读取不存在记录时会抛出 `DOCUMENT_NOT_FOUND`。首次玩家登录和无效会话查询必须把该错误视为“未找到”；权限、网络、配额等错误不得按空记录吞掉。
7. 验收完成后归档服务版本、后端 commit、前端 commit、默认域名、requestId 和测试结论，不归档 Secret。

## 6. CLI 诊断安全

`tcb cloudrun detail --json` 的 `ServerConfig.EnvParams` 可能包含全部环境变量原文。禁止把完整输出复制到工单、聊天、日志或验收报告。必须先删除 `EnvParams`，或仅提取域名、规格、副本数、端口和版本等非敏感字段。
## 7. 远程启动配置

P5A 起需要 `remote_configs` 集合和固定文档 `bootstrap`。`npm run db:check:wechat` 会确保集合存在。

首次初始化或后续更新时，在本地安全环境执行：

```bash
BOOTSTRAP_CONFIG_CONFIRM=PUBLISH \
BOOTSTRAP_UPDATED_BY=operator-name \
BOOTSTRAP_MAINTENANCE_ENABLED=false \
BOOTSTRAP_CLOUD_SAVE_ENABLED=true \
npm run bootstrap:publish:wechat
```

可选变量为 `BOOTSTRAP_MAINTENANCE_MESSAGE`。用 `npm run bootstrap:publish:wechat -- --dry-run` 先预览要发布的维护和云存档开关配置。

部署移除自建版本控制的后端后，用下列命令先预览、再清理 `remote_configs/bootstrap` 的两个旧版本字段。清理不操作玩家存档或其他配置字段。

```bash
npm run bootstrap:publish:wechat -- --remove-version-fields --dry-run
BOOTSTRAP_CONFIG_CONFIRM=PUBLISH npm run bootstrap:publish:wechat -- --remove-version-fields
```

## 8. 玩家头像昵称资料

P5B1 起需要 `player_profiles` 集合。部署新代码前后均可执行：

```bash
npm run db:check:wechat
npm run profile:check:wechat
```

第一条命令会确保集合存在；第二条只写入随机 `profile-probe-*` 文档，验证首次写入、读取、更新，并在 `finally` 中删除测试文档。命令不输出昵称头像以外的玩家数据，也不会访问现有玩家资料。部署后还需在微信开发者工具由用户点击资料页刷新按钮，验收真实授权、`PUT /v1/profile`、冷启动 `GET /v1/profile` 和首页头像刷新。

## 9. 公告和 COS 上传

公告阶段新增 `announcements` 集合，部署前运行 `npm run db:check:wechat` 会在缺失时创建。通用上传接口由服务器使用 `COS_SECRET_ID/COS_SECRET_KEY` 写入 COS；密钥不得配置在管理后台或小游戏前端。存储桶保持“公有读、私有写”，并给该服务端密钥配置尽量小的对象上传权限。

后台图片与游戏资源共用主桶 `miao-1487859276`，统一放入 `admin/uploads/`。对象名为 `原文件名_北京时间YYYYMMDD_UUID.真实后缀`，原始图片字节直接上传，单文件不超过 5MB。WebP 转换由 COS 桶工作流负责，须覆盖 `admin/uploads/`，并以同目录、同名替换后缀生成 `.webp`。例如原图 `海报_20261019_ID.png` 对应输出 `海报_20261019_ID.webp`，公告保存输出对象的引用。

部署时同步设置 `COS_BUCKET=miao-1487859276`、`COS_REGION=ap-guangzhou` 和 `COS_PUBLIC_BASE_URL=https://cdn.sujiegame.com`。服务端密钥需要主桶 `admin/uploads/*` 的 `cos:PutObject` 和 `cos:HeadObject` 权限。PNG/JPEG 上传后会直接查询 COS 确认 WebP 已生成，最多查询 20 次，未就绪时各次间隔 1 秒；查询失败或输出一直未就绪则返回 `FILE_PROCESSING_FAILED`，不返回可能立即 404 的 CDN 链接。CDN 源站继续使用主桶，新文件采用新 URL。

验证新公告能通过 CDN 显示后，再单独安排旧公告图片迁移；修改环境变量不会改写已有公告中的 URL。旧桶删除前仍需核对历史引用。

## 闯关榜部署

排行榜阶段新增 `level_leaderboard` 集合。部署新代码前执行：

```bash
npm run db:check:wechat
```

新云存档和微信资料会自动更新榜单。首次部署后执行一次历史回填：

```bash
npm run leaderboard:backfill:wechat
```

后台接口为 `GET /admin/v1/leaderboards/level?page=1`，固定每页 20 条。小游戏中的微信好友榜使用开放数据域，不读取该集合，也不会把微信好友关系写入服务器。


## 排行榜异步补偿

- 云存档和微信资料保存、后台回滚不再等待排行榜读写；只在主记录写入成功后唤醒同步任务。
- `cloud_saves`、`player_profiles` 各自新增内部布尔字段 `leaderboardSyncPending`，与主数据在同一次文档写入中保存，无需新增集合、环境变量或迁移旧存档。
- 服务启动后主动补偿；写入后尽快唤醒；服务运行期间每 30 秒重试一次。每批最多处理 20 条存档和 20 条资料，失败玩家不会阻断另一个来源及后续玩家。有积压时可能需要多轮处理。
- 成功后条件清除标记：云存档匹配 revision；资料匹配更新时间、昵称和头像地址，旧任务不能清掉新内容的标记。确认失败可重复投影，不增加主存档 revision。
- 日志中的“排行榜同步失败，保留待同步标记”表示主数据仍已保存，检查排行榜/数据库状态后等待补偿即可；日志仅含来源、内部玩家 ID 和错误类型，不记录存档、token 或头像内容。
- 容器停止或缩容到零期间没有后台重试时限保证；待同步状态保存在数据库，服务再次启动后继续处理。上线后需在真实云托管环境验证故障恢复与重启补偿，本地测试不代替云端验收。
- 缺少标记的历史记录仍正常读取，不会自动全量扫描回填；历史榜单修复继续使用已有的 `leaderboard:backfill:wechat` 脚本。


## 排行榜查询性能

- 复用现有 `sortKey` 和用户文档 ID，无需重写历史榜单，不修改后台接口或每页 20 条的交互。
- 无筛选：数据库直接按 `sortKey` 排序、偏移分页，只返回最多 21 条候选，无需名次统计。
- 精确用户 ID：按文档 ID 直接读取；命中后用一次 `sortKey < 目标排序键` 计数得到全榜名次，用户不存在或组合条件不匹配时不做名次统计。
- 平台/昵称筛选：条件下推数据库，再按命中记录分页；多条候选的全榜名次通过一次 `match + bucket` 聚合计算，不为每个用户额外发请求。榜单仓储每次最多两次数据库请求（不含管理员鉴权），不会把全部历史页下载到后端。
- 在 CloudBase 控制台确认 `level_leaderboard` 的 `sortKey` 升序索引；平台筛选建议建立 `platform` 升序、`sortKey` 升序的组合索引。本次只调整代码和文档，未在线上创建或更改索引。
- 昵称继续按字面包含、忽略大小写匹配，正则特殊字符已转义。包含匹配仍可能在数据库侧扫描候选，深页 `skip` 也仍有数据库侧偏移成本；本次减少数据回传及请求数量，不把它们宣称为常数时间或全量索引命中。
- 排行榜实时变化，查询与翻页不是冻结快照；需要上线后结合实际数据量、索引执行计划和请求耗时验证。本地万条模拟数据只证明查询路径、读取条数及排名正确性，不代表线上耗时基准。

SDK 能力参考：[CloudBase JS 文档数据库](https://docs.cloudbase.net/api-reference/webv3/database)、[分桶聚合](https://docs.cloudbase.net/api-reference/server/node-sdk/database/aggregate/stages/bucket)。
