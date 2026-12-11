# 测试服务双常驻实例与正式环境禁止闲置缩零

2026-12-10。用户要求“要不多开一个，防止冷启动导致”“正式的服务器…坚决不允许”闲置后长等待。本轮授权仅增加现有测试服务冗余、明确正式部署要求；没有变更正式环境。

## 变更前

实时读取miao-user-rebuild-test：005正常，MinNum=1、MaxNum=1，CPU=1、Mem=2，OperationMode=alwaysScale，TimerScale=[]。因此此前6秒故障不能直接归因为该服务闲置缩到0；应用与网关日志也仅见快速的成功重试。

## 实际执行

先保存现状，使用官方现行tcbr UpdateCloudRunServerConfig接口仅将服务基础配置MinNum/MaxNum改2。回查确认只有这两个字段改变，镜像、环境变量和其他配置一致。但该接口没有同步改变已运行005的1实例配置。

为实际生效，向用户说明后，以原005镜像URL执行同镜像配置滚动更新：UpdateCloudRunServer，DeployType=image、ReleaseType=FULL，Items仅MinNum=2、MaxNum=2。不上传、构建或部署当前工作区尚未发布的p_/i_主键代码，不清库。

平台生成配置版本miao-user-rebuild-test-006，任务2896064。最终：

- 任务finished，无FailReason；服务normal。
- 006承接100%流量。
- 服务与当前版本均MinNum=2、MaxNum=2。
- 2个容器均Running。
- 006镜像URL与005完全一致，环境变量与005完全一致。
- 无定时缩容规则。保持alwaysScale，最小2，不能因无访问自动缩至0。
- /health HTTP200，单次端到端474.682ms。该健康检查不是资产GET，不用它冒充新资产接口耗时或真机验收。

旧tcb ModifyCloudBaseRunServerVersion接口先后返回参数类型错误、ServiceNotExist，均未成功变更；随后切换现行tcbr接口。未将失败调用记作已扩容。

## 正式环境要求

已更新docs/deployment/CloudBase-Run微信部署说明.md的0实例默认、CLI示例与上线验收：最小至少2，最大至少2；全天常驻、不允许夜间或其他定时策略降至0。上线前核对实际运行实例和流量，就绪后接入流量，并分开验收闲置10/30/60分钟后的首包服务端/端到端耗时。

正式环境可以没有业务流量，实例仍须保持运行。常驻实例解决缩零冷启动问题；HTTP连接闲置仍可能单独发生，客户端连接生命周期修复与真机验收继续保留。多实例不代替网络链路排查。

实例计算资源从一份增加到两份，将增加常驻算力费用；数据库、网络等费用不据此假定整体翻倍。

## 证据

outputs/player-primary-key-20261210/instance-scale-final-verification.json保存脱敏最终核对；同目录保存调用回包与前后配置用于复核。原始服务详情含环境变量，不得复制到聊天或公开文档。

现行官方依据：https://docs.cloudbase.net/run/deploy/configuring/autoscaling/about-instance-autoscaling 。
