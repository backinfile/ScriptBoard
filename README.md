# ScriptBoard

v2.18.1 提供 22 项 MCP 主机文件工具，支持 OAuth 读写授权，并修复 Linux 受管 Broker 启动问题。[发布说明](./docs/RELEASE_NOTES.md) · [Linux v2.16.4 受管安装升级步骤](./docs/upgrade-linux-v2.17.0.md)

简体中文 | [English](./README_EN.md)

**在浏览器中管理 Windows 或 Linux 主机上的文件、脚本和运行状态。**

ScriptBoard 适合个人服务器、小团队工具机和内部运维主机。安装后即可使用主机上已有的脚本，无需迁移文件或搭建额外的脚本仓库。

[下载最新版本](https://github.com/backinfile/ScriptBoard/releases/latest) · [发布说明](./docs/RELEASE_NOTES.md) · [快速安装](#快速安装) · [开始使用](#开始使用)

> [!WARNING]
> ScriptBoard 可以运行主机上的脚本。请只向可信用户开放，并避免将管理界面直接暴露到公网。

![ScriptBoard 机器状态](./docs/images/readme/overview-zh.png)

## 远程工作台

概览显示本机与已启用采样的 SSH 主机。主机、身份、转发规则和采样设置在侧边抽屉中编辑。

在 **远程 → 主机管理 → SSH 身份** 新建身份、查看关联主机、重命名或更换凭据。切回 **SSH 主机** 新建主机，从主机行打开终端或文件。「更多操作」提供测试连接、编辑和该主机的转发规则。可导入 OpenSSH 配置、保存分屏布局、使用命令片段。SFTP 双栏可在两台主机间直接复制文件，浏览器显示进度。编辑器在远端确认写入后关闭，遇到冲突可对照服务器内容后再保存。在 **远程 → SSH 监控** 查看多主机指标与趋势。选择主机可设置采样间隔（5–3600 秒，默认 15 秒）、静默告警或查看日志与进程。在数据库的新增或编辑抽屉中，MySQL/MariaDB、Redis 和 PostgreSQL 均可选择直连或已登记的 SSH 跳板。使用跳板时，数据库地址填写从该主机可访问的地址。打开「全部数据库」可查看直连和跳板连接；选择 SSH 主机可筛选其连接，切回时保留查询标签和草稿。

**远程 → 端口转发** 显示实际监听地址。设备本机的 TCP 端口使用 `scriptboard forward --url <规则提供的地址> --listen 127.0.0.1:3307`，按提示输入票据。WSS 可用 `--ca` 指定私有 CA 证书。服务端本地转发与 SOCKS 监听 ScriptBoard 主机，反向转发监听 SSH 主机。浏览器站点使用独立域名，设置 `SCRIPTBOARD_FORWARD_BASE_URL`（例如 `https://sites.example.net`），将该域名的通配子域名指向 ScriptBoard；本机开发可直接使用 `*.localhost`。

Web 与 CLI 支持 HTTP/WS 或 HTTPS/WSS，数据库与转发站点可按目标选择明文或 TLS。显式跳过证书校验会带来中间人攻击风险。**设置 → 系统维护 → 应用更新** 显示版本检查结果。便携版支持手动检查，受管版可后台下载并确认重启安装，开发构建不参与更新。

## 主要功能

- 浏览、搜索、预览、编辑、上传和下载文件；上传结果逐项显示新创建、已覆盖或已重命名；通过“跳转”输入路径或搜索当前目录、子目录及全部主机位置，自动进入文件所在分页并高亮定位
- 收藏和分组管理常用文档，通过独立快捷访问页整理常用目录
- 使用灵感空间整理笔记、链接、待办、计时器和自由画板，所有登录用户共同查看和编辑
- 运行 PowerShell、Python、Shell、Batch、CMD 和 Node.js 脚本
- 在 **设置 → 账户 → 浏览器通知** 分别开启 Run 完成和网站故障与恢复提醒。通过 HTTPS 或本机地址访问，保持任一已登录页面打开，点击通知可查看详情。
- 保存常用任务，可按计划自动运行；可定义执行参数，运行前逐项填写，脚本经 `SCRIPTBOARD_PARAM_<名称大写>` 环境变量读取，也可在启动参数中用 `{{PARAM_<名称大写>}}` 引用
- 查看 CPU、内存、存储、应用和运行历史。应用页每 5 秒只刷新已开启的列表，切回页面时立即更新。
- 查看 Docker、Kubernetes 和网站状态。Kubernetes 支持资源列表、关系拓扑和节点分布，可按命名空间与物理机筛选。拓扑支持拖动、缩放和全屏。
- Kubernetes 负载表可通过「显示列」查看完整镜像和最近启动时间。点击资源可查看详情、事件和有权限读取的 Pod 日志。
- Kubernetes 页面自动刷新读取后台快照，手动刷新立即采集。Docker 容器数据每 15 秒采集一次。网站列表自动刷新只检查状态变化。
- 搭建自定义状态面板：数值、百分比、配额、键值、网站、镜像仓库卡片；卡片可附加操作按钮，一键触发快捷执行或从浏览器直发 HTTP 请求；面板支持私有、公开只读、访问 Key 操作和匿名操作四档分享方式，卡片配置可导出导入
- 在数据库工作台切换连接，备份和恢复 MySQL/MariaDB，并查看 Redis 数据
- 在“资源 → 镜像仓库”使用与数据库页一致的连接侧栏，按 namespace 浏览镜像，查看版本、压缩大小和创建时间；新连接默认只读，可测试连接并切换为允许修改，通过“清理规则”预览批量删除范围
- 管理用户、角色、审计记录和外部调用
- 主机安全登录记录支持按 SSH 密码、公钥或 Windows RDP、网络登录类型筛选

登录记录的自定义日期需同时填写起止日期，跨度最多 31 天；清空两个日期可使用快捷时间范围。

<p align="center">
  <img src="./docs/images/readme/files-zh.png" alt="ScriptBoard 文件页面" width="49%">
  <img src="./docs/images/readme/redis-zh.png" alt="ScriptBoard 数据库工作台（Redis）" width="49%">
</p>

界面支持简体中文和美式英语，并适配桌面与移动浏览器。

在 Kubernetes 集群连接中填写「物理机标签键」，例如 `infra.example.com/physical-host`。将同一台物理机上的 Node 标记为同一个标签值。Service 与 Pod 的端点连线需要集群凭据拥有 `discovery.k8s.io` 下 `endpointslices` 的列表权限。

## 支持环境

| 系统 | 架构 | 安装包 |
| --- | --- | --- |
| Windows 10/11、Windows Server 2019+ | amd64、arm64 | `*-setup.exe` |
| 使用 systemd 的 Linux | amd64、arm64 | `.run` |

请先安装脚本所需的解释器，例如 PowerShell、Python 或 Bash。ScriptBoard 暂不提供 Docker 部署包。

## 快速安装

从 [GitHub Releases](https://github.com/backinfile/ScriptBoard/releases/latest) 下载与系统和架构匹配的安装包。

### Windows

在管理员 PowerShell 中运行：

```powershell
.\scriptboard-vX.Y.Z-windows-amd64-setup.exe
```

### Linux

```bash
chmod +x ./scriptboard-vX.Y.Z-linux-amd64.run
sudo ./scriptboard-vX.Y.Z-linux-amd64.run
```

安装完成后，ScriptBoard 会作为系统服务运行，默认访问地址为 <http://127.0.0.1:8787>。

## 开始使用

1. 打开 <http://127.0.0.1:8787>，首次访问会进入管理员设置页。
2. 使用启动窗口的初始化链接，或读取令牌文件后粘贴到页面：
   - Windows：`C:\ProgramData\ScriptBoard\state\secrets\initialization-token`
   - Linux：`/var/lib/scriptboard/state/secrets/initialization-token`
3. 设置用户名和密码，保存后自动进入应用。令牌有效期为 24 小时；未完成设置时重启服务会生成新令牌。
4. 前往“资源 → 文件”，选择已有脚本或上传文件，然后开始运行。

已有账号直接登录。侧栏底部可退出登录。自动部署可配置 `--admin-password-file` 跳过首次设置；每次启动时会将指定凭据写入数据库一次，运行期间以账户设置为准。忘记密码时使用下方的本机恢复命令。

MySQL 连接默认打开本地备份；实例离线时仍可查看、下载备份，以及查看计划和执行记录。备份文件由浏览器原生下载。点击数据库连接可切换实例，悬停显示完整名称和连接地址。点击备份计划名称可查看 Cron、未来五次执行时间和分页执行记录。
打开备份计划编辑器时会刷新业务数据库列表。
点击操作历史中的记录可查看状态、处理进度和失败原因。

Redis 键空间支持选择冒号（`:`）或双冒号（`::`）分段，默认使用双冒号；分页和键值预览保留所选模式。

编辑 Redis 连接时，密码留空会保留原密码；无密码实例修改地址、端口或 TLS 设置时，请明确勾选“使用空密码”。

镜像仓库支持 Docker Registry V2 目录接口、HTTP、HTTPS 和显式跳过证书验证（存在中间人攻击风险）。删除前会在抽屉中列出同一 digest 关联的全部 tag；规则按镜像创建时间手动执行。Registry 需启用删除功能，释放磁盘空间还需服务端垃圾回收。目录或 tag 枚举超出限制时会拒绝生成清理计划，请缩小范围。

## 脚本内存限制

受管安装让 Web 和 Broker 常驻。Runner 按本机任务唤起，最后一个任务收尾后默认空闲 5 分钟退出。可在 YAML 中设置 `runner_idle_timeout: 5m`，设为 `0s` 可保留已启动的 Runner。

在“设置 → 实例设置 → 内存限制”抽屉中调整总额度、默认任务额度及平台专属额度。管理员和维护者可修改；额度保存在实例状态库中。默认任务额度保存后立即用于新任务，运行中任务不变；Runner 总额度和平台专属额度重启后生效。

任务或快捷执行的“任务内存上限”留空继承最新默认值，也可填写 `512MiB`、`8GiB` 或 `unlimited`。额度包含子进程；运行详情保留当次任务额度。

Windows 默认总额度 4 GiB、每次运行 4 GiB、单进程 2 GiB；单进程额度在内存限制抽屉中调整。Linux 默认 Runner 服务总额度 2 GiB，每次运行不另设上限；swap 额度默认为 `0`，也可设置容量或 `unlimited`。Linux 受管执行需要 cgroup v2；按任务设置内存不会自动改变 swap 策略。

全局配置修改后，以管理员身份运行 `scriptboard service restart` 生效；Windows 便携运行重新启动进程。Linux 全局额度由受管服务实施，便携运行的任务限额需要置于委派了 memory 控制器的 systemd 服务中。Linux 请使用此命令同步服务额度，直接 `systemctl restart` 不会重写额度。Runner 启动日志显示已应用的配置。

`unlimited` 只取消对应层的限制：任务仍受全局额度和 Windows 单进程额度约束。取消所有额度可能耗尽宿主内存；系统自身或上级服务的限制仍然有效。

## 远程访问

默认情况下，ScriptBoard 仅允许本机访问。如需远程使用，建议通过可信 VPN、零信任网络或 HTTPS 反向代理接入，并限制可访问的用户和网络。

## MCP Agent 接入

在“设置 → 接入与通知 → MCP 客户端与授权”复制当前实例的 Codex CLI 或 Claude Code 命令。执行员和观察员可在“设置 → 账户 → Agent 授权”复制命令。其他支持远程 MCP OAuth 的客户端可直接粘贴服务地址。首次连接按客户端提示在浏览器授权。

**本地 stdio**。在客户端机器安装 Node.js 22 或 24 和 npm，将页面的“本地 MCP（stdio 配置）”复制到支持 `mcpServers` 的客户端。客户端用 `npx` 启动固定版本的 `mcp-remote`，首次使用需要下载。它通过 stdin/stdout 提供工具，连接配置中指定的 ScriptBoard 实例并复用浏览器 OAuth 授权。本机部署默认连接 `http://127.0.0.1:8787/mcp`。

使用自签 CA 时，可在桥接进程的 `env` 中通过 `NODE_EXTRA_CA_CERTS` 指定 CA 文件。若显式选择“跳过证书验证”，先运行 `npm install -g mcp-remote@0.17.2`，再复制该项配置。此选项使桥接进程无法验证服务器身份，存在中间人攻击风险。

使用 Codex 的本地 stdio 模式也可以直接添加命令。

```sh
codex mcp add scriptboard -- npx -y mcp-remote@0.17.2 http://127.0.0.1:8787/mcp --transport http-only --allow-http
```

**远程 Streamable HTTP**。客户端直接连接服务地址。以下是默认本机地址的示例，远程连接换成客户端能访问的实例地址。

```sh
# Codex CLI
codex mcp add scriptboard --url http://127.0.0.1:8787/mcp

# Claude Code
claude mcp add --transport http scriptboard http://127.0.0.1:8787/mcp
```

观察权限支持查询主机状态、快捷执行项、运行历史、计划和网站状态。可按状态或来源筛选 Run，再用返回的 `run_id` 读取详情和日志。执行员及以上角色批准 `scriptboard.execute` 后可启动已发布的快捷执行项，或按角色权限停止 Run。

主机文件读权限 `scriptboard.host_files.read` 面向执行员、维护员和管理员，支持浏览、搜索、下载、读取文本与日志、查看权限。维护员和管理员可批准 `scriptboard.host_files.write`，使用上传、编辑、移动、权限设置和回收站操作。写权限包含读权限。移动、修改权限和批量清理需在授权后 10 分钟内调用，超时后重新授权。

Codex 可用下列命令为已添加的连接请求主机文件写权限。需要同时启动快捷运行时，将 `scriptboard.execute` 加入权限列表。

```sh
codex mcp login scriptboard --scopes scriptboard.host_files.write
```

大文件用 `stage_host_upload` 每次暂存最多 600 KiB。上传完成后，把 `upload_id` 交给 `upload_host_files` 或 `save_host_text`。批量上传每个文件最多 1 GiB，单批最多 2 GiB。ZIP 最多 2 GiB，用 `archive_id` 和 `next_offset` 继续读取，每段最多 512 KiB。普通文件用 `read_host_file` 按字节范围读取。

可在 YAML 中关闭整组 MCP/OAuth 路由：

```yaml
mcp_enabled: false
```

MCP 复用 `listen`、TLS、`allowed_hosts`、`trusted_proxies` 和 `canonical_external_url`。修改 `listen` 使服务监听非回环地址时，MCP 会随主服务一起开放；非回环明文 HTTP 会暴露登录和操作流量，应优先使用 TLS、可信 HTTPS 反向代理或受控专用网络。

## 常用命令

```text
scriptboard service status
scriptboard doctor --config CONFIG_PATH
scriptboard help
```

如果忘记管理员密码，请先停止服务，再运行：

```text
scriptboard admin reset --config CONFIG_PATH
```

## 更新与备份

管理员可在「系统设置 → 系统维护 → 应用更新」中下载安装签名发布包，Windows 服务安装同样支持。更新前建议备份需要保留的主机文件、ScriptBoard 状态目录和自定义配置。

## 更多信息

- [项目文档](./docs/)
- [发布说明](./docs/RELEASE_NOTES.md)
- [安全问题报告](./SECURITY.md)

## 灵感空间

进入“资源 → 灵感空间”，点击顶部“新建空间”并填写名称。内容自动保存；新建空间保存失败时可重试。单击页签即可切换空间，右侧“空间操作”菜单可重命名或删除；误删可在底部工具栏撤销。底部悬浮工具栏切换“查看 / 编辑”，编辑时可添加笔记、链接、待办、计时器和画板，并修改模块标题、内容或排列顺序。画板支持 10 种颜色、局部橡皮和可编辑文字；文字可换行、调整字号与颜色、拖动和删除，操作可撤销。查看时仍可跳转链接、勾选待办、使用计时器和平移画布。

画板支持画笔、直线、箭头、矩形和椭圆，拖拽绘制并可撤销。提供小、中、大、超大四档视窗；尺寸切换不缩放已有笔迹。选择“移动画布”后拖动，或使用方向键平移；鼠标中键也可临时平移。“回到原点”重置视图。超大视窗适配右侧可用区域，面板切换栏始终固定。

保存后通过 SSE 通知其他客户端获取最新状态；断线重连会重新同步。查看模式自动更新，编辑模式自动更新未编辑的模块，并保护正在输入的内容。内容自动保存在服务端，所有登录用户均可查看和编辑，未登录不可访问。不同模块分别进行版本比较和保存；同一模块冲突时保留本地内容，可选择共享版本或明确保存本地版本。面板结构冲突会提示并保留本地备份。新建共享空间默认最多 32 个面板、总计 300 个模块，单面板最多 100 个模块；单模块最多 200 条待办或链接，总笔迹最多 60,000 个点，总文档大小最多 4 MiB。升级时将已有个人面板完整迁入共享空间；合并数据超过默认容量时保留足够容量供继续编辑。无 JavaScript 时仍可使用基础表单编辑笔记、链接与待办；自由绘画、画布平移和实时计时需要 JavaScript。

### 嵌入另一个 ScriptBoard

在被嵌入实例的“设置 → 页面嵌入”中选择“指定地址”或“全部地址”，保存后立即生效并保留。指定地址每行填写一个完整来源（协议、主机及可选端口，不含路径或末尾斜杠）。选择“全部地址”允许任何网站嵌入本实例，可能被用于诱导点击或操作。

默认禁止嵌入。首次在设置页保存前，沿用 `config.yaml` 的 `frame_ancestors`、环境变量 `SCRIPTBOARD_FRAME_ANCESTORS`（逗号分隔）或 `--frame-ancestor` 启动参数；支持 `"*"` 允许所有来源。设置页保存后优先于启动配置。

在父实例“自定义页签”中填写目标实例 URL，选择“保留目标登录态”并启用，使用目标实例自己的账号登录。两个实例应使用不同主机名，避免同名 Cookie 冲突。同站 HTTP 可用；跨站登录需要目标 HTTPS 且浏览器允许第三方 Cookie，HTTPS 父页不能嵌入 HTTP 目标。浏览器拦截时使用“在新窗口打开”。嵌入后可切换并保留界面语言。这不会共享两个实例的账号或 Key 登录。

### Git 项目

在「资源 → Git 项目」添加远端仓库或接入已拉取的仓库。支持自选目录、打开目录、批量拉取和更新、切换分支、丢弃改动及强制更新。主机需安装 Git，接入已有仓库需要服务账户能访问该工作区，并使用受支持的 `origin` 地址。支持 HTTPS、HTTP、SSH 和 Git 协议。HTTPS 可显式跳过证书验证，跳过验证可能遭受中间人攻击。

快捷执行默认使用当前本地脚本。可在单项或分组编辑中选择运行前要更新的 Git 项目。先更新分组项目，再更新单项项目。任一更新失败时跳过脚本。

可编辑记录支持最多 500 字的私有备注。Registry 连接默认只读，可测试连接、查看镜像详情并预览批量操作。

公开操作按钮显示运行结果。详见[面板配置格式](docs/DASHBOARD-CONFIG-FORMAT.md)。

镜像版本按创建时间从新到旧排列，未知时间置后。面板支持中英文操作、手机编辑；镜像清理前可展开核对所选范围。

面板中的镜像仓库卡片可按路径前缀逐级折叠；当前浏览器分别记住每张卡片的折叠状态。支持 ETag 的仓库会复用未变更镜像的大小和创建时间，标准 Registry 跳过 Harbor 推送时间查询。

全仓（`*`）和命名空间扫描会显示进度并在重启后续扫。新进入展示范围的版本和首位版本优先检查，历史版本分五轮复查。打开“每轮核对全部展示版本”即可逐轮核对历史标签。同一 Registry 的后台和手动刷新共享请求限速。在 ScriptBoard 日志中查找 `Registry scan completed`，可查看一轮的请求分类、HTTP 耗时和限速等待。

数据卡片支持 HTTP 和 HTTPS。访问内网 API 时，在卡片设置中勾选「允许访问私网和自定义端口」。HTTPS 默认验证证书，跳过验证有中间人攻击风险。

从源码构建需要 Go 1.26.11 或更新版本；构建与发布说明见[发布指南](docs/RELEASING.md)。
