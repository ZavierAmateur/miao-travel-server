# 测试管理后台上线记录

日期：2026-12-11（北京时间）。

## 访问与范围

- 地址：https://admin-test.sujiegame.com
- 账号与密码：仅保存在本机独立限权的登录文件，不写入本文、Git 或公开部署包。
- 本轮支持：独立管理登录/退出、环境识别、玩家ID精确查询、平台筛选和分页、昵称头像、普通/签到/总金币、投影恢复后的体力、四类道具、最高通关及当前关卡、微信/抖音独立排行榜查询。
- 本轮没有资产调整写接口，也未发布正式后台。保留原游戏测试入口，不做游戏流量切换。

## 部署

- 源码仍在三个既有工作区的 codex/user-system-rebuild；没有合并 main，本轮代码尚未提交推送。
- 测试API：miao-api@test，127.0.0.1:3101，专用 miao-api-test 系统用户，Node24.24.0。
- 制品：20261211T101919Z-e7421705。
- 代码：/opt/miao-api/test/current；静态页：/var/www/miao-admin/test/current。
- Apache：只新增 zz-miao-admin-test.conf；启用 proxy/proxy_http 模块，一次 graceful 加载；SVN 仍为默认443站点。
- DNS：admin-test A记录指向123.207.241.112；正式admin域名未添加。
- 证书：测试域名独立有效证书，2027-03-11 16:59:59北京时间到期；当前没有自动续签任务，到期前需要重新签发并仅替换测试证书。
- 数据仍留在CloudBase，玩家读取既有 rebuild_miao_players/profiles/level_leaderboard 数据；管理员使用 rebuild_miao_admin_test_users/sessions/audit_logs 专用集合。本轮没有创建独立数据库实例或迁库，不声称已完成实例级数据库隔离。

## 验证

- 服务端48文件334测试通过，typecheck/lint/build通过；前端10文件18测试通过，lint/类型检查/测试构建通过。
- 独立审阅发现的环境域名配错、模板占位口令和详情迟到响应串账号问题已修正，并补RED→GREEN回归。
- 真实CloudBase测试管理登录、Cookie属性、13位玩家列表、详情、资产/进度、两平台榜、非法Origin拒绝、退出撤销均通过。
- Chrome真实浏览器：登录、玩家列表、资产及进度展示、刷新恢复会话、微信/抖音榜切换、退出通过；无pageerror或5xx。
- SVN：前后原地址 /main/ 均401，认证挑战和实际服务证书一致；原Apache配置、SVN站点、认证文件和证书文件摘要一致；Apache主进程PID一致。未修改仓库/权限，也未使用任何SVN账号进行checkout/update/commit；实际客户端读写验收不能由401替代。
- 恢复基线：/var/backups/miao-admin-test/20261211T101919Z-e7421705/baseline.json；启用结果同目录activation.json。若测试站点后续异常，只撤销新增测试站点并检查后graceful恢复，不能修改SVN作为回退。

## 登录信息与证据

本机交付目录：当前聊天 outputs/test-admin-deploy-20261211/，其中登录信息.local.txt权限600，不能混入任何压缩包或Git；浏览器截图和验证JSON单独保存。
