# SSH 连接设计审查

## 原始用户输入

```text
$worktree-task  频繁连接其他机器的ssh 这个设计对吗？你去搜搜相关项目或者行业公认设计
```

```text
修改，并允许设置间隔时间
```

```text
合并 清理分支
```

## 审查计划

- 从 `dev` 的 `9df542a` 创建 `../worktrees/ScriptBoard/ssh-connection-review`，核对 SSH 监控、终端、转发、SFTP 和数据库的建连路径。
- 对照 SSH 协议、OpenSSH、Ansible 和 Netcatty Monitor，判断后台采样应如何复用连接，并记录可验证的最小改法。

## 结果

**无代理 SSH 采样适合 ScriptBoard。健康主机的后台采样值得复用已认证连接。** 后端每次成功采样结束后等待 15 秒，由 3 秒调度器启动下一轮。新一轮会重新拨号、握手并认证，经过跳板时各跳也会重建。各浏览器读取后端已有快照，浏览器数量不会倍增后台 SSH 登录次数。Linux 采集脚本等待 1 秒测 CPU，在一轮耗时低于 3 秒且调度稳定时，约 18 秒启动一轮，每台主机每小时约 200 次新登录。这是按代码推算的估计。 [采样与调度](../../../internal/remoteworkspace/monitor.go) · [逐跳建连](../../../internal/remoteworkspace/ssh.go) · [快照](../../../internal/remoteworkspace/monitor_history.go)

- SFTP 和数据库隧道已经按主机 ID 复用已认证连接，无借用时 45 秒回收。终端、转发监听器各自持有连接，连接测试与指纹探测做新建连。现有池在全局锁内握手，慢主机缓存未命中会阻塞其他主机借用。监控命令超时也依赖关闭整条连接，直接改成借用连接会改变超时行为。 [连接池](../../../internal/remoteworkspace/pool.go) · [监控命令](../../../internal/remoteworkspace/monitor.go) · [连接测试](../../../internal/remoteworkspace/service.go)
- SSH 原生支持在同一条连接上打开多个通道。OpenSSH 提供空闲后退出的连接复用，Ansible 默认空闲 60 秒退出。Netcatty Monitor 通过宿主复用 SSH 连接，并在监控引擎里限制并发。OpenSSH 的 `MaxSessions` 可以约束一条连接上的并发会话。 [RFC 4254](https://datatracker.ietf.org/doc/html/rfc4254#section-5) · [OpenSSH 连接复用](https://man.openbsd.org/ssh_config#ControlPersist) · [Ansible SSH](https://docs.ansible.com/projects/ansible/latest/collections/ansible/builtin/ssh_connection.html#parameters) · [Netcatty Monitor](https://netcatty.app/zh/plugins/netcatty-monitor/) · [Netcatty 采集引擎](https://github.com/binaricat/netcatty-monitor-plugin/blob/d2fa46fc8c50318e1898b60d85cb168e7276d01b/src/services/monitorEngine.ts#L336-L374) · [OpenSSH 会话上限](https://man.openbsd.org/sshd_config#MaxSessions)
- 已部署 Prometheus 指标采集的环境可使用现有 exporter。Node Exporter 在目标机器提供主机指标，由 Prometheus 抓取。 [Prometheus 官方指南](https://prometheus.io/docs/guides/node-exporter/)

## 实施与验证计划

第一版仅让后台采样复用 SSH 传输。复用现有 Go SSH 拨号、指纹验证和配置失效机制，按主机档案保留已认证连接，每轮打开、关闭一个 exec 通道。单轮超时应只影响采样，采样连接失效后由下一轮重建。跳板或凭据更新、主机禁用和服务退出应使相关连接失效，空闲连接及时回收。并发拨号应有上限，同一主机的拨号应合并，慢主机不应阻塞其他主机。先保留终端、转发监听和按需操作各自的生命周期。

最小验证使用可计数的测试 SSH 服务端。连续多轮采样应只有一次认证，且每轮有独立 exec 通道。覆盖断线后的重连、采样超时的隔离、慢主机不阻塞其他主机，以及跳板或凭据更新后重新握手。

在每台主机的「采样设置」中保存采样间隔。沿用 15 秒默认值，验证已有配置兼容和新配置持久化。

## 实施结果

- 已启用的 SSH 主机各自复用后台采样连接，包括整条跳板链。每轮新开并关闭一个命令通道。断线后由下一轮重建，停止采样、修改主机连接配置或轮换凭据时释放相关连接。后台同时最多运行 8 个采样。
- 「采样设置」按主机保存 5–3600 秒的间隔。旧配置使用 15 秒。正常采样按两轮开始时间之间的间隔安排，失败仍按配置间隔退避。
- 定向 Go 测试通过。真实回环 SSH 连接验证两轮采样在目标主机和跳板都只认证一次，覆盖断线恢复、跳板身份轮换、采样超时与其他 SSH 会话隔离、停用释放及慢主机隔离。配置测试覆盖旧值、越界和重启恢复。前端 JavaScript 语法与差异空白检查通过。
