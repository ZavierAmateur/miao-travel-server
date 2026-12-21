# 第四步 · 小游戏后端接入 PostgreSQL

## 从一次开局理解改造

游戏发起 `POST /v1/runs/start` 时，携带开局编号、操作 ID 和关卡。服务先在 [EnergyService](../../src/domain/energy/EnergyService.ts) 中计算体力和恢复时间，再调用玩家仓储保存结果。规则和客户端协议沿用原实现。

[PgPlayers](../../src/db/pg/players.ts) 在短事务中锁住该玩家的记录，重新核对体力、恢复时间、管理版本、开局序号和最近操作。如果另一次请求先改了相关状态，当前写入返回失败，业务层按原有规则重读。不同玩家可分别更新。金币和操作回执也在同一条玩家记录里提交，避免只改余额却没记下操作 ID。

## 启动路径和数据表

[服务入口](../../src/server.ts) 调用 [buildConfiguredApp](../../src/configuredApp.ts) 选择同一套数据库实现。选用 PostgreSQL 时，连接失败、权限不符、数据库未建表或版本不符都会阻止启动。选用 CloudBase 时无需 PostgreSQL 配置。旧版独立的 `src/app.ts` 和运维工具不参与这条重构服务路径。

| 表 | 用途 |
|---|---|
| player_identities | 用平台、AppID 和 OpenID 对应的身份摘要定位玩家编号 |
| players | 保存玩家状态，含金币、体力、道具、进度、签到和操作回执 |
| profiles | 昵称和头像 |
| level_leaderboard | 平台内排名，先比较回退版本再比较关卡，拒绝过时成绩 |
| announcements | 公告正文、图片引用和投放条件，图片继续使用 COS |
| admin_users、admin_sessions、admin_audit | 测试管理员、会话和审计记录，与正式后台分开 |
| miao_migrations | 标记已应用的结构版本，业务账号只能读取 |

玩家编号由 `player_ids` 序列生成，保留 10000001，从 10000002 开始。并发首登允许跳号。同一身份只能绑定一个编号。身份和玩家两张表只保存身份摘要，微信登录响应仍按原协议提供 OpenID。玩家文档用 JSONB 保存，字段顺序可能变化，管理员重复提交编辑时按内容比较。

## 本机验证

使用 Node.js 22 和 PostgreSQL 17。将 `initdb` 和 `pg_ctl` 加入 PATH，以普通系统用户运行。测试在独立临时目录生成新的 PostgreSQL 集群，仅通过 Unix 套接字连接，使用测试密码鉴权。微信和抖音登录平台在测试中返回模拟身份。测试结束后关闭并清理临时集群。

```sh
npm ci --ignore-scripts
npm run typecheck
npm run lint
npm run build
npm run test:pg
npm test
```

`npm run test:pg` 强制运行数据库测试。普通 `npm test` 在本机缺少 PostgreSQL 工具时跳过实际建库部分。测试入口为 [Postgres.test.ts](../../test/Postgres.test.ts)。

## 第五步部署所需参数

只适用于第三步的独立空库。迁移命令和服务进程分别注入以下变量，不共用密码文件。容器要加入已有的 `miao-test-empty_private` 网络，通过服务名 `db` 访问。游戏后端还需要能访问平台登录接口的出站网络。宿主机 Nginx 如需访问游戏容器，仅将后端端口映射到本机回环地址。

| 变量 | 建表任务 | 游戏服务 |
|---|---|---|
| APP_ENV | test | test |
| PERSISTENCE_DRIVER | postgres | postgres |
| NODE_ENV | production | production |
| PGHOST、PGPORT | db、5432 | db、5432 |
| PGDATABASE | miao_test_empty | miao_test_empty |
| PGUSER | miao_test_migrator | miao_test_app |
| PGPASSWORD_FILE | 容器内的迁移密码路径 | 容器内的业务密码路径 |
| 运行命令 | `npm run pg:migrate` | `node dist/server.js` |

- 先构建再执行建表任务。建表使用迁移账号，事务和数据库锁保护版本变更。重复运行不清空数据。应用进程不负责建表。部署前确认第三步中迁移账号创建的表和序列自动授予业务账号所需权限。
- 宿主机密码源文件为 `/etc/miao-test/empty-pg-migrator` 和 `/etc/miao-test/empty-pg-app`。两者只有 root 可读。镜像使用非 root 的 node 用户，须为各自容器准备仅该用户可读的只读密钥挂载，并验证权限。不要把密码写进仓库、镜像、日志或命令行。
- 运行服务单独配置测试 JWT_SECRET（至少 32 字节，使用新密钥），各平台测试凭据 WX_APPID、WX_SECRET、TT_APPID、TT_SECRET。按需启用测试后台和 COS。启用后台时固定 ADMIN_WEB_ORIGIN 为 `https://admin-test.sujiegame.com`，使用测试专用管理员。不要沿用正式会话或生产密钥。
- `GET /health` 在 PostgreSQL 模式下检查玩家表能否读取。正常返回 200，读库故障返回 503。还要实际验证登录、开局、存档、后台与重启读回，才能切换测试流量。

## 第六步 · 独立的测试副本

后端仅允许 APP_ENV=test 下的 miao_test_empty 和 miao_test_import。后者使用单独的 PostgreSQL 实例、数据卷、凭据和 miao-test-import_private 网络。通过 compose.import-db.yaml 启动数据库，通过 compose.import-api.yaml 运行迁移任务及业务服务。PGHOST 仍为 db，PGDATABASE 改为 miao_test_import。空库实例保留用于回退。

重构正式库的四类业务数据按一次性快照处理。只保留平台身份摘要，不存储明文 OpenID。测试环境独立签发登录令牌。玩家状态和操作去重记录保留，后台编辑记录排除，榜单和资料使用测试昵称和空头像。新玩家序列从源计数器与已分配玩家 ID 的最大值之后开始。导入时先在事务内校验再回滚，确认表和序列均复原后再提交，禁止覆盖已有玩家的测试库。

接入客户端前单独隔离原测试服的登录缓存、存档和待提交操作。管理员、域名、真机验收单独处理。
