
# MCP 主机文件本地测试

测试日期为 2026-12-09。独立 WSL Ubuntu 部署使用 ScriptBoard Web、Broker 和 Runner 三个进程，监听 <http://127.0.0.1:19187>。Web 使用独立服务账号，Broker 通过 Unix socket 验证调用方。测试通过 HTTP 和 OAuth PKCE 执行，实例与测试数据保留。

## HTTP 验证

| 条目 | 结果 |
| --- | --- |
| 登录、监控、Web 文件页、OAuth 发现、未授权请求返回 401 | 通过 |
| 根目录和目录列表、分页、搜索、文件信息、文本与二进制分段读取、ZIP 下载 | 通过 |
| 文件日志历史和追踪游标、受保护状态文件拒绝读取 | 通过 |
| 新建目录、批量上传、覆盖上传、文本摘要冲突、编辑旧版恢复 | 通过 |
| 权限读取、Linux 权限写入、单项重命名和批量移动 | 通过 |
| 跨文件系统移动、状态查询、取消及回滚 | 通过 |
| 回收、列举、重命名恢复、确认后永久删除、批量清理 | 通过 |
| 已发布快捷运行从 Broker 校验到 Runner 执行、运行状态及日志 | 通过 |
| 独立 OAuth 读写权限、只读工具列表、OAuth 撤权 | 通过 |

初次测试的数据批次为 `case-049ae481`。Windows 真实 OAuth、独立 Broker 和角色矩阵由 `TestMCPHostFilesThroughDatabaseAuthorizedBroker` 验证，覆盖 Windows ACL、角色限制、敏感操作授权过期、撤权和受保护文件。

## 仓库验证

| 检查 | 结果 |
| --- | --- |
| Linux 全量 Go 测试 | 通过 |
| Windows Go 测试 | 最终版本 Web 包 508 项分为 5 组通过，其余 Go 包通过 |
| `go vet ./...`、Windows 构建、Linux `CGO_ENABLED=0` 构建 | 通过 |
| Chromium 浏览器回归 | 通过 |
| Linux OAuth、MCP 与 Broker 启动包竞态检查 | 通过 |
| Linux 仓库竞态门禁 | 通过 |
| Windows SCM 服务边界门禁 | 通过。管理员进程验证了 Windows 服务定义、ACL、按需启动、恢复、停止、重启和卸载。测试服务已清理。模拟外部服务定义时，清理脚本拒绝卸载 |

## 分段传输复测

WSL 三进程部署以最终代码重新启动，22 项主机文件工具及已发布快捷运行通过 HTTP 验证。最终复测数据批次为 `case-dd5ad4ce`。

| 条目 | 结果 |
| --- | --- |
| 2 MiB 分段上传、刷新令牌后续传、重复分段、写入后字节一致性 | 通过 |
| 另一 OAuth 客户端读取 ZIP 分段或续传上传、未完成上传提交 | Windows 和 Linux Broker 集成测试均验证拒绝 |
| 同名冲突后重新提交完成的暂存文件、已提交 ID 再使用 | Broker 集成测试通过 |
| ZIP 分段拼接、36 MiB 输入归档、暂存文本保存与摘要冲突 | 通过 |
| 暂存令牌族隔离、到期和关闭时清理、并发占用拒绝 | Windows 测试与 Linux 竞态测试通过 |


## Windows SQLite 关闭验证

Windows 全量运行曾在应急证据导出和 MCP 元数据用例中遇到临时数据库文件占用。元数据用例可单独复现，Windows 句柄查询确认持有者为测试进程。升级到 `modernc.org/sqlite v1.40.1`，修复取消查询时结果集未关闭的问题。升级后 MCP 元数据用例连续运行 10 次通过，Windows CLI 整包与 Web 分组测试均通过。[上游修复](https://gitlab.com/cznic/sqlite/-/merge_requests/81)

## Broker 审计并发复测

SQLite WAL 下，Web 与 Broker 各自的进程内锁无法阻止另一个连接在审计事务读取链尾之后先提交。实测出现 `SQLITE_BUSY`，导致已执行的文件操作无法完成结果审计。审计事务现在在读取链尾前取得 SQLite 写锁。新增双连接回归用例。修复前第二个写入者可以抢先提交，修复后先开始的审计事务保留写入权，后续提交仍形成一条完整审计链。加入修复后，Linux 全量竞态门禁和三进程 HTTP 复测均通过。
