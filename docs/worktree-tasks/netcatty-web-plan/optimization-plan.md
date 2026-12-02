# ScriptBoard 远程 SSH 工作台优化方案

把 ScriptBoard 的「远程」做成一套以主机为中心的工作台。用户从浏览器登录，选择已保存的主机，在同一个上下文打开终端、SFTP、转发、数据库和监控。目标网络由 ScriptBoard 服务端访问，浏览器连接同一个 ScriptBoard 实例即可在不同设备上使用已保存的配置。

主机管理、SSH 终端、SFTP、端口转发、数据库、监控、命令片段和自动更新纳入同一版本，统一联调和验收。[整版实施计划](implementation-plan.md)

## 源码和界面对照

| 功能 | Netcatty 参考 | ScriptBoard 基础与改造 |
| --- | --- | --- |
| 主机与身份 | Vault 的列表、网格和树支持分组、标签、搜索、快捷连接。Identity 可被多个主机引用。Known Hosts 独立维护指纹。 | 沿用数据库连接侧栏和新增连接抽屉。主机档案、身份和指纹各有稳定 ID。默认列表，支持分组、收藏、最近连接、目标测试和管理。 |
| 导入与便携配置 | 可以从 SSH 配置、其他客户端或备份导入主机。Cloud Sync 同步桌面设备上的 Vault。 | 同一 ScriptBoard 实例天然共享服务端配置。补 OpenSSH 配置导入预览、查重和元数据导出，备份复用实例现有机制。 |
| SSH 路由 | Electron 主进程负责密码、公钥、交互式认证、跳板与代理。React 渲染层通过 preload 接口请求连接。 | 保留 Go Web 前端，以 Broker 的连接模块承载 SSH。支持直连和已保存的跳板链。协议认证要求由服务器决定，网页登录沿用已有设置。 |
| 终端界面 | xterm.js 实现终端输入、缩放与高亮。标签、树形分屏、焦点和布局预设独立于 SSH 传输。 | 主机列表与终端标签常驻，按需加载 xterm.js。支持交互式输入、分屏、搜索、配色、字体、移动快捷键、当前工作目录和布局。 |
| 恢复与性能 | 桌面会话恢复可重建标签和布局，启动新的连接。底层会话和输出缓冲有独立生命周期。 | 区分浏览器重连原 SSH 会话、SSH 断开后新建会话、服务重启后恢复布局。输出批量传递，有界缓存，关闭标签后释放浏览器渲染资源。 |
| SFTP | 双栏和终端侧栏共用路径、重命名、冲突处理、传输队列和编辑。支持复用已认证 SSH 连接、按服务端能力打包下载。 | 套用 ScriptBoard 文件页已有的面包屑、拖放和任务反馈。浏览器的文件选择器承担设备侧文件访问。提供终端侧栏、独立双栏、目录传输、文本编辑和打包下载。 |
| 端口转发与站点 | 独立规则列表管理本地、远程、动态三种模式。Host Browser 在 Electron 中按所选主机走 SSH。 | 提供保存规则、启停、状态和固定目标的浏览器打开入口。数据库复用内部 TCP 通道。支持本机 TCP、反向转发和受管 SOCKS，界面常驻显示监听位置。 |
| 命令片段与工作流 | Snippets 支持分组、变量、快捷键和终端调用。Agent 可获得用户选定的终端或主机上下文。 | 新建「命令片段」供终端预览或插入命令。ScriptBoard 的快捷执行、计划和 Run 按既有宿主语义工作。既有 MCP 继续使用现有授权与工具。 |
| Database 连接与查询 | 插件经宿主发放的字节流连接直连或 SSH 目标。界面左侧对象树，上方 SQL 标签，下方结果、消息与导出。 | 已有 MySQL/MariaDB 对象、SQL 控制台、写入二次认证、备份恢复及 Redis 键空间。改进现有查询页面，支持 PostgreSQL 对象与只读查询，将 MySQL/MariaDB 的写入、备份及恢复接入 SSH 通道。 |
| Database 进阶 | 插件另有多引擎、ER 图、结构差异、服务状态、BI 图表和 Agent 侧栏。 | 本版交付对象详情、结果分页、CSV/JSON 导出和查询图表。数据图表复用 ScriptBoard 既有看板表现形式。 |
| Monitor 采集 | Monitor 对选定主机按频率采样，支持跨操作系统、后台退避、进程/服务/容器与日志。 | 主机状态支持 SSH 来源。本机、其他 ScriptBoard 实例和 Kubernetes 连接继续使用各自的采集方式。服务端定时采样，多个浏览器看同一份快照。 |
| Monitor 界面 | Fleet 卡片、表格、Wallboard、多主机曲线、告警和日志，主机卡能跳到终端或文件。 | 在现有机器概览增加 SSH 卡片与列表、同屏趋势、告警。主机详情增加日志、进程和服务页签，按能力显示按钮。 |
| 桌面扩展 | 上游还集成本机 Shell、串口、Telnet、Mosh/ET、RDP/VNC、系统 SSH Agent、系统剪贴板和扩展市场。 | 本版围绕 SSH，用户设备上的 TCP 监听由配套 CLI 提供。RDP/VNC、串口与插件市场属于其他产品能力。 |

**Netcatty 主程序** [主仓库与界面](https://github.com/binaricat/Netcatty/blob/7e44b774f83095877247d8e4958ecb23a90c4229/README.md) · [SSH 会话](https://github.com/binaricat/Netcatty/blob/7e44b774f83095877247d8e4958ecb23a90c4229/electron/bridges/sshBridge/startSession.cjs) · [工作区模型](https://github.com/binaricat/Netcatty/blob/7e44b774f83095877247d8e4958ecb23a90c4229/domain/models/workspace.ts) · [会话恢复](https://github.com/binaricat/Netcatty/blob/7e44b774f83095877247d8e4958ecb23a90c4229/docs/session-restore.md) · [SFTP 通道](https://github.com/binaricat/Netcatty/blob/7e44b774f83095877247d8e4958ecb23a90c4229/electron/bridges/sftpBridge/openConnection.cjs) · [打包下载](https://github.com/binaricat/Netcatty/blob/7e44b774f83095877247d8e4958ecb23a90c4229/docs/features/sftp-packed-download.md) · [转发运行时](https://github.com/binaricat/Netcatty/blob/7e44b774f83095877247d8e4958ecb23a90c4229/electron/bridges/portForwardingBridge.cjs) · [Host Browser](https://github.com/binaricat/Netcatty/blob/7e44b774f83095877247d8e4958ecb23a90c4229/components/HostBrowserSidePanel.tsx) · [Command Snippets](https://github.com/binaricat/Netcatty/blob/7e44b774f83095877247d8e4958ecb23a90c4229/components/SnippetsManager.tsx)

**Database v0.3.5** [界面及功能](https://netcatty.app/en/plugins/netcatty-database/) · [SQL 工作台](https://github.com/binaricat/netcatty-database-plugin/blob/dd2f7680d340365898aa2344bb226ffffd09891c/src/ui/DatabaseWorkbench.tsx) · [SQL 标签页](https://github.com/binaricat/netcatty-database-plugin/blob/dd2f7680d340365898aa2344bb226ffffd09891c/src/ui/components/SqlQueryTab.tsx) · [SSH SQL 会话](https://github.com/binaricat/netcatty-database-plugin/blob/dd2f7680d340365898aa2344bb226ffffd09891c/src/sshHostSqlSession.ts) · [插件声明](https://github.com/binaricat/netcatty-database-plugin/blob/dd2f7680d340365898aa2344bb226ffffd09891c/netcatty.plugin.json)

**Monitor v0.2.6** [界面及功能](https://netcatty.app/en/plugins/netcatty-monitor/) · [采集引擎](https://github.com/binaricat/netcatty-monitor-plugin/blob/d2fa46fc8c50318e1898b60d85cb168e7276d01b/src/services/monitorEngine.ts) · [采集器](https://github.com/binaricat/netcatty-monitor-plugin/blob/d2fa46fc8c50318e1898b60d85cb168e7276d01b/src/domain/collectors.ts) · [告警](https://github.com/binaricat/netcatty-monitor-plugin/blob/d2fa46fc8c50318e1898b60d85cb168e7276d01b/src/domain/alerts.ts) · [对比视图](https://github.com/binaricat/netcatty-monitor-plugin/blob/d2fa46fc8c50318e1898b60d85cb168e7276d01b/src/ui/CompareView.tsx)

**ScriptBoard 基线** [数据库界面](../../images/readme/redis-zh.png) · [文件界面](../../images/readme/files-zh.png) · [概览界面](../../images/readme/overview-zh.png) · [SQL 路由](../../../internal/web/routes.go) · [多实例状态](../../../internal/fleetstatus/manager.go) · [领域模型](../../../CONTEXT.md)

## 自动更新对照

| 环节 | Netcatty | ScriptBoard 与改进方向 |
| --- | --- | --- |
| 检查与下载 | 支持的打包版本通过 `electron-updater` 检查，按自动更新偏好触发下载，也可手动检查。 | 正式版已经自动检查稳定版。下载安装的准备阶段由管理员发起。准备作业在后台运行，设置页和全局入口显示同一进度。用户在下载期间可切走页面，回来时读取同一任务。 |
| 状态与入口 | Electron 主进程广播状态，打开较晚的窗口可读取快照。设置页和提示使用同一更新状态，提供下载进度、重启安装和发布页入口。 | 更新页已显示版本、更新源、运行中的 Run 和安装事务，重启后可查询状态。建议把状态和主按钮收敛成「检查更新」「下载」「重启并安装」，失败时就地重试或打开发布页。 |
| 安装与服务恢复 | 桌面端下载完成后提示用户重启安装，安装前复用未保存内容处理。应用退出时不自动安装。 | 已有签名包、独立 Updater、服务切换、数据库快照和失败回滚。保留管理员确认安装，在原维护状态显示受影响的任务。阻止更新打断活跃的文件写入、恢复操作及当前政策已保护的 Run。空闲终端和转发可随确认后的重启关闭，页面保留布局并提示重连。 |
| 包型差异 | Linux AppImage 与受支持的 deb、rpm、pacman 包可走应用内更新。未标记 Linux 包和 Snap 可走发布页。 | Windows/Linux 受管安装复用现有自动安装入口。便携构建使用检查和手工安装，开发构建提示安装模式。沿用现有发布流水线和签名清单。 |

[Netcatty 更新桥接](https://github.com/binaricat/Netcatty/blob/7e44b774f83095877247d8e4958ecb23a90c4229/electron/bridges/autoUpdateBridge.cjs) · [更新状态](https://github.com/binaricat/Netcatty/blob/7e44b774f83095877247d8e4958ecb23a90c4229/application/state/useUpdateCheck.ts) · [系统设置界面](https://github.com/binaricat/Netcatty/blob/7e44b774f83095877247d8e4958ecb23a90c4229/components/settings/tabs/SettingsSystemTab.tsx) · [官方发布说明](https://netcatty.app/en/release-notes/)

[ScriptBoard 更新页](../../../internal/web/ui/templates/updates.html) · [当前界面快照](../../../integration/browser/snapshots/updates-service-control.png) · [检查与准备](../../../internal/update/manager.go) · [安装与回滚](../../../internal/update/helper.go) · [现有发布工作流](../../../.github/workflows/release.yml) · [自动检查与确认安装](../../adr/0115-auto-check-and-require-admin-approval-for-updates.md)

## 工作台结构

```text
ScriptBoard 侧栏      主机管理          活动会话   构建机  生产机  ＋
远程                 搜索              生产机 · ops · 已连接
  主机管理            收藏／分组        ┌─────────────────┬────────────────┐
  端口转发            生产机            │ 终端             │ 文件 · /srv   │
                     构建机            │                  │ 上传 / 下载    │
                                       └─────────────────┴────────────────┘
                                       终端 / 文件 / 转发 / 监控 / 数据库
```

- 主机详情负责「连接」「文件」「新建转发」。监控和数据库仍有各自的入口，打开时带上主机上下文。主机 ID 一致，视图切换后可返回原会话。
- 桌面默认一个大终端和按需打开的文件栏。分屏标出焦点，手机切换为单面板和可触摸的 Ctrl、Esc、Tab、方向键。界面沿用 ScriptBoard 的颜色、Lucide 图标、抽屉和表格。
- 主机、终端和转发的状态各自显示。主机展示最近测试结果，终端显示连接和重连状态，规则显示运行、停止、失败与入口。数据库和监控的结果始终标注所选数据源。
- 前端对照以源码和官方截图为依据。实际布局、键盘焦点和传输反馈在本机外部浏览器的整版验收中核对。

## 实施架构

```mermaid
flowchart LR
    Browser["浏览器"] <-->|"HTTP(S) / WebSocket"| Web["ScriptBoard Web"]
    Web <-->|"现有本机 IPC · 管理调用及流式会话"| Broker["Broker · SSH、SFTP、转发"]
    Broker <-->|"SSH、数据库连接与指标采集"| Host["已登记的主机和服务"]
    Web --> Runner["Runner · 本机 Run"]
```

**沿用 Web、Broker、Runner 三进程。** Web 使用现有 Go 模板、原生 JS 和路由权限。Broker 按现有 Redis/MySQL 的方式保存和解封凭据，新增一个 SSH 连接模块负责拨号、PTY、SFTP 和转发。SQLite 记录主机、身份引用、指纹、规则和用户布局。Runner 继续执行已有的本机 Run。SSH 实时流在现有本机通道上增加一个明确的流式操作，普通管理调用维持原 RPC；文件传输参考已有的分块接口。 [Broker 请求分发](../../../internal/privilegebroker/broker.go) · [文件分块](../../../internal/privilegebroker/hostfiles.go) · [秘密存储](../../../internal/secretstore/store.go) · [三进程约定](../../adr/0163-ship-four-trust-boundaries-as-one-versioned-product.md)

**安全按现有产品基线处理。** 使用当前登录、固定角色、会话撤销、同源校验、主机密钥确认和现有审计。登记连接后日常启动终端、浏览文件和启停转发由当前登录授权。改写数据库等已有的再认证规则继续适用。连接、传输和更新均复用现有权限体系。 [身份授权](../../../internal/identity/authorization.go) · [现有 MFA 约定](../../adr/0175-keep-mfa-enrollment-optional.md)

**保持用户的连接方式选择。** WebSocket 随部署支持 HTTP/WS 或 HTTPS/WSS。SSH 校验目标主机指纹。数据库保留直连、TLS、明文和其协议支持的显式跳过验证。浏览器访问转发的站点使用与管理页面分开的服务入口，避免让目标站点运行在管理页面的 Origin。该入口在需要浏览器转发时配置，终端、SFTP 和数据库内部通道沿用原地址。 [监听设置](../../adr/0165-default-to-loopback-and-allow-configured-listen-addresses.md) · [传输兼容性](../../adr/0167-support-explicit-secure-and-plaintext-transports.md)

Netcatty 和两个官方插件的代码、截图及资源用于行为对照。ScriptBoard 使用自己的 UI 和实现，按仓库依赖流程引入 xterm.js 和所需 Go 库。 [Netcatty 许可证](https://github.com/binaricat/Netcatty/blob/7e44b774f83095877247d8e4958ecb23a90c4229/LICENSE) · [Database 许可证](https://github.com/binaricat/netcatty-database-plugin/blob/dd2f7680d340365898aa2344bb226ffffd09891c/LICENSE) · [Monitor 许可证](https://github.com/binaricat/netcatty-monitor-plugin/blob/d2fa46fc8c50318e1898b60d85cb168e7276d01b/LICENSE)

## 部署模式与空闲内存提案

**受管安装建议保留 Web 和 Broker 常驻，让 Runner 在最后一个本机任务结束并空闲一段时间后退出。** SSH 终端、SFTP、端口转发和 SSH 监控由 Broker 连接目标主机，远程会话可以跨越本机 Runner 的退出与唤起。Broker 继续负责授权、审计签名、通知和备份。[Web 启动装配](../../../internal/bootstrap/web.go) · [Broker 工作台](../../../internal/privilegebroker/broker.go) · [执行身份](../../adr/0172-default-runner-to-privileged-host-control.md)

### 同类项目如何分工

| 项目 | 可借鉴的机制 |
| --- | --- |
| 1Panel v2 | 主节点运行 Core 和 Agent，从节点只运行 Agent。部署角色决定一台机器上需要哪些服务。[官方部署说明](https://1panel-dev.github.io/docs/v2/installation/v1_migrate_steps/) |
| Cockpit | systemd 按访问激活 Web 服务，登录后在 Linux 用户会话中启动 bridge。无人登录或最后一名用户断开后，Web 服务可在空闲时退出。[Cockpit 手册](https://docs.cockpit-project.org/cockpit-guide/370/guide/cockpit-manual.html) |
| Apache Guacamole | Web 处理认证和界面，guacd 代理远程协议，为新建的远程连接派生子进程。[官方架构](https://guacamole.apache.org/doc/gug/guacamole-architecture.html) · [guacd 进程实现](https://github.com/apache/guacamole-server/blob/main/src/guacd/proc.c) |
| Termix | 插件可用主机 ID 复用核心 SSH 接口。API 2 的插件后端各有 Node 进程。没有后台声明、服务或监听器的插件在首次请求时启动，空闲 10 分钟后退出。[官方后端文档](https://docs.termix.site/develop/backend/#the-plugin-process) |

### 受管安装的改动与验收

1. **拆开启动依赖。** 分别对当前 Broker 和 Runner 执行 `go list -deps`，两者都包含 `scriptboard/internal/web`。将各自的启动装配移出共用包，共享必需的配置和状态目录逻辑。再用同一命令检查依赖，单独测量此次改动的内存收益。[启动装配](../../../internal/bootstrap/)
2. **补上空闲退出。** Linux 已有 systemd socket，Windows 已有按需服务和命名管道。当前 Runner 启动后一直等待服务停止。建议从接收连接时开始记录占用，覆盖握手、执行、输出排空、退出状态回传和资源清理。最后一项完成后才开始计时。现有 `Server.Close` 会终止活动进程，空闲回收应在确认排空后正常退出。[Runner 启动](../../../internal/bootstrap/runner/runner.go) · [任务连接与收尾](../../../internal/runnerhost/host.go)
3. **验证退出临界点。** 在退出前后分别提交计划任务，按 Run ID 核对每项任务只执行一次、末行输出完整、退出码正确。Linux 验证 socket 在进程退出时仍接收请求；Windows 验证停止中的服务可完成退出并重新提供管道。仅在确认请求尚未提交时重试启动。同期保持一个 SSH 终端和一次 SFTP 传输，检查两者在 Runner 退出和唤起期间的连续性。[受管连接装配](../../../internal/bootstrap/web.go) · [Linux 服务](../../../internal/platformservice/service_unix.go) · [Windows 服务](../../../internal/platformservice/service_windows.go)

### 如何衡量收益

受管现场样本报告整体占用约 123 MiB，其中 Runner 约 18 MiB。另有约 18.8 MiB 的模板启动累计分配数据，它统计启动期间的分配总量，不能用于推算进程退出后释放的物理内存。

同机、同配置、同监控频率比较当前受管版、仅拆启动依赖的受管版和增加 Runner 空闲退出的版本。分别记录长时间空闲、首次本机任务启动、高频任务和最后一个任务收尾后的服务进程数、私有驻留内存及提交到开始执行的延迟。在相同监控配置下另测并发 SSH、SFTP 传输峰值、连接关闭后的内存和首次 SSH 连接耗时。根据任务频率和冷启动代价选择空闲时限，报告实际节省量。

### Web 和 Broker 的内存实测

2026 年 12 月 2 日在 botyun 的原受管实例上两次读取进程的 `smaps_rollup`，间隔约三分钟。Web 的 PSS 为 63.65–64.02 MiB，Broker 为 52.10–52.42 MiB，两者合计约 116 MiB。PSS 将共享页按比例分摊。匿名页分别约 39 MiB 和 32 MiB，其余主要为文件映射。采样时 Runner 未运行。

在本机 WSL 的 Linux/amd64 环境，用 Go 1.26.11 编译当前实现和临时对照版本，使用相同的合成数据库、两个 Go 逻辑处理器和相同的堆采样设置。Broker 经本地测试身份启动，Web 使用独立测试状态。每个版本冷启动一次，连续两次 GC 后读取活跃堆。工作台场景通过 HTTP 实际登录，依次打开主机、监控、转发和数据库四个页面。没有重启线上服务。

| 对照改动 | 条件 | 活跃堆（改动前 → 后） | 进程 PSS（改动前 → 后） |
| --- | --- | --- | --- |
| Broker 移除对 Web 启动装配的间接导入 | 空闲 | 10.57 → 1.07 MiB | 39.78 → 22.24 MiB |
| Web 模板首次使用时解析并缓存 | 空闲 | 11.54 → 4.01 MiB | 49.84 → 38.30 MiB |
| 同一模板改动 | 登录并访问四页后 | 11.74 → 4.67 MiB | — |
| 在按需模板版本上预生成并嵌入静态资源与版本摘要 | 空闲 | 4.01 → 2.51 MiB | 38.30 → 35.95 MiB |
| 同一静态资源改动 | 登录并访问四页后 | 4.67 → 3.18 MiB | — |

登录会触发 Argon2 密码校验，其临时内存归还给操作系统的时间会影响短时 PSS。因此登录后的对照采用 GC 后的活跃堆。线上收益需在相同访问和监控负载下复核。

1. **先拆 Broker 的启动依赖。** 两个命令共用的 `bootstrap` 包导入了 Web，使 Broker 也执行页面初始化。把 Broker 启动装配独立成包，共享安装目录识别逻辑。对照构建的 `go list -deps` 已不包含 `internal/web`，原有凭据、授权、审计和后台工作继续由 Broker 处理。[Web 装配](../../../internal/bootstrap/web.go) · [Broker 装配](../../../internal/bootstrap/broker/broker.go)
2. **Web 按页面解析模板。** 当前启动时解析 65 个不同的页面模板，每次还要解析公共片段。对照版本用 `sync.OnceValue` 在首次访问时解析并复用结果。正式改动可用构建测试逐一解析全部模板，并测登录、主机页和较大页面的首次请求延迟。用户访问过的模板会保留，长期节省量取决于实际打开的页面。[模板装配](../../../internal/web/app.go)
3. **静态资源在构建时打包。** 当前启动时拼接主 CSS、JS，并把多个资源再拼接一次计算版本摘要。实验将八个资源字符串和同内容的摘要在编译前生成，额外减少约 1.5 MiB 活跃堆。实现时应让常规构建也产出一致的字节与缓存版本。[资源构建与响应](../../../internal/web/app.go)
4. **高输出 SSH 终端用环形回放缓冲。** 当前滚动窗口满后，每写入新数据都会复制最近的 256 KiB。在 Linux 写入微基准中，每次按 4 KiB 写入 1 MiB，三次取每次平均。现实现累计分配 110.31 MiB，保留相同回放窗口的环形原型分配 1.13 MiB，留存内容和起始偏移一致。该收益发生在持续输出期间。正式改动须验证跨回绕读取、刷新续接和已断开会话的清理。[终端回放](../../../internal/remoteworkspace/ssh.go)

Web 和 Broker 的主 SQLite 连接池均已限制为一个连接。现场数据库文件映射的 PSS 在两个进程中各约 0.02 MiB，但 SQLite 的缓存也可能落在匿名内存中。现有证据支持优先处理页面依赖和缓冲复制；后台采样、数据库缓存与 SFTP 分块可在对应负载出现时单独剖析。[Web 数据库](../../../internal/store/sqlite/sqlite.go) · [Broker 数据库](../../../internal/bootstrap/broker/broker.go)
