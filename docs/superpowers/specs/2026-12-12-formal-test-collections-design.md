# 同CloudBase环境正式测试独立集合设计（已授权）

2026-12-12。用户选择A并明确开始：正式新建一套集合，主动预建四个真正有昵称且头像的旧微信玩家，只导入金币和关卡；不在登录时导入，不建立正式测试数据同步或关联。

同一CloudBase环境沿用现有测试玩家/资料/榜集合。正式使用 rebuild_miao_production_players、rebuild_miao_production_player_profiles、rebuild_miao_production_level_leaderboard；管理员沿现有环境命名，生产为 rebuild_miao_admin_production_users/sessions/audit_logs。APP_ENV固定选择全部目标，正式缺环境不得回落测试。代码同一套，测试只从dev、正式只从main发布。

一次性离线工具读取明确的旧 players/cloud_saves/player_profiles 并备份，筛微信且昵称头像都非空，仅四人。身份使用旧账号已保存的SHA256(platform,appId,openId)，新正式独立分配8位ID，写i_映射和p_玩家。旧库无明文openId，因此正常身份模型支持已核验哈希；日常登录仅凭微信提供的身份在本环境内匹配，不查旧库、测试库或迁移表，不补发金币和进度。预建余额取旧save.modules.user.gold，最高通关取level-1（当前样本1/6/11/14，均非终关），体力10、道具0，旧签到/卡册等不导入。昵称头像单独用于识别玩家与榜展示。全部正式记录在登录前已存在，工具只插入，已存在完全相同可重跑；不覆盖发生变化的正式数据。

手机存储对非现有测试端点增加环境命名范围，覆盖登录、全量本地user档、道具/广告待发队列、资料及好友榜发布游标。保留现有测试缓存名称与数据字节；同平台、appId、数字ID在不同端点仍分开。

正式签名增加环境上下文，测试旧令牌保持兼容；即使误配相同基础密钥也不互认。微信好友托管成绩使用独立正式键，仅认可明确的测试/正式域名，未知端点禁用好友读写。

本步不启用正式站点/API，不合main，不购买服务器或数据库，不改Apache/SVN。逻辑隔离仍共享CloudBase资源和环境级权限，不宣称物理或独立权限边界。
