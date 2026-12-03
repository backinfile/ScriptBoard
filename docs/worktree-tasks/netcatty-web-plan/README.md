# ScriptBoard 远程工作台任务记录

基线为 `dev` 的 `f64134add44e73513b65f786b98c40892513a00a`。工作树位于 `../worktrees/ScriptBoard/netcatty-web-plan`。

## 原始输入

<details>
<summary>工作区约定与仓库指南</summary>

~~~text
# AGENTS.md instructions for <ScriptBoard repository root>

<INSTRUCTIONS>
# Global workspace conventions

- Create Git worktrees under `../worktrees/<projectName>/<task-slug>` relative to the repository root. Do not place worktrees directly alongside the repository in its parent directory.

<!-- set-global-rules:start -->
## 用户协作约定

### 表达偏好

请在所有回答及你撰写的内容中遵循以下表达偏好：

1. 直接说明结论、事实、理由和必要步骤，语气自然、明确。详细程度按任务需要展开，保留有价值的解释、推导、依据、例子和细节。精简的对象是赘述。

2. 对准备添加的反面解释、范围声明、保留说明和风险提醒，先判断：删去这句话，是否会实质改变我对答案、结果状态或下一步行动的理解？如果不会，且它主要用于预防假想误解、提前免责或凑齐注意事项，就直接删除。不要换一种委婉说法保留同样的冗余信息。

3. 优先正面陈述“是什么、能做什么、已经做了什么、为何如此”。避免无端追加“这只是……不代表……”“这并不意味着……”，避免主动罗列没做什么、未涉及什么和不保证什么。“不是……而是……”仅在对比或纠错确有帮助时使用，避免成为惯用句式。

4. 让结论的强度与证据一致。将必要的对象、条件、数据范围和实际状态直接写进结论。证据充分时明确判断；确有不确定性时，指出具体不确定之处及其影响。避免反复堆叠“可能、一定程度上、相对而言”等弱化词。

5. 直接回答问题、解释机制、纠正错误所需的否定句正常使用。对于我明确要求说明的事项，以及省略后会造成实质误解的重要限制、失败或未完成事项，应准确交代。根据重要性放在相关结论旁或简短的状态说明中，优先用一句话说清具体事实及影响，下一步按需补充。避免孤立地写“未验证”“不保证”“仅供参考”，也不要机械增加“风险提示”“局限性”等段落。

6. 撰写文档、介绍、邮件等成稿时，按目标读者的需求组织正文。必要的制作过程说明放在交付说明中；成稿聚焦读者需要的内容，避免混入对自身工作范围的解释、假想争议和例行免责声明。

7. 输出前自行检查并清理上述赘述，直接交付整理后的答案。无需复述这些偏好，也无需宣布你已遵守。

### 修改、设计与测试

- 进行修改任务时使用最小改动。
- 修复 bug 时，先查明并修复根本原因，不以容错、兜底或补漏逻辑代替根因修复。
- 进行设计类任务时，文本内容面向使用者生成。明确区分“实现要求”和“面向用户的文本”，实现要求只用于指导实现，不写入面向用户的文本；用户侧内容保持简洁、易理解。少用标语和 slogan。界面文案只保留名称、数量、状态和必要的按钮文字。操作提示、辅助说明、副标题、帮助文案及设计解释，仅在我明确要求时添加。功能通过布局、图标和交互体现。交付前删除所有自行添加的多余说明。
- 进行任务时，只自动执行验证当前改动所必需的最小测试；完整、全面的测试等全部工作完成后，再向用户说明测试范围并请求同意，取得同意后执行。
<!-- set-global-rules:end -->

--- project-doc ---

# Repository guidance

## Agent skills

### Issue tracker

Issues and PRDs are tracked as local Markdown under `.scratch/`; external PRs are not a triage surface. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the canonical labels `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, and `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

This is a single-context repo using root `CONTEXT.md` and `docs/adr/`. See `docs/agents/domain.md`.

## 分支与发布

+ `dev` 是唯一主干和默认分支；`main` 已废弃，禁止继续提交、合并或发布。
+ 小改动可直接提交到 `dev`；大功能从 `dev` 创建功能分支，CI 通过后合并并删除。
+ 发布前在 `dev` 完成测试，并按需更新面向用户的 `README`。
+ 从 `dev` 创建 `release/X.Y.Z`，在同一提交打 `vX.Y.Z` Tag，由项目 workflow 发布。
+ 执行发布任务时，必须主动检查并优先遵循仓库已有 GitHub Actions workflow。
+ release 分支和正式 Tag 不可修改；发现问题须回到 `dev` 修复、测试，再发布新版本。修复问题时要添加简要注释记录下
+ worktree创建目录：../worktrees/projectName/xxxx
+ 本地部署在默认情况下都是测试用的，可以添加足够的测试数据来进行测试（不用删除），可以直接打印本地部署的相关密码等到输出中。
+ 要求同步修改readme文档，要求：尽量精简描述；文字需要面向使用者，不要过多的解释性文字。
+ 发布中进行检查发布状态时，可以一分钟检查一次。

## 前端设计原则

+ 图标：统一使用 Lucide 图标，界面全程禁止使用表情符号。
+ 设计标准：对标 Awwwards 顶级网站水准，达到 Awwwards、FWA、CSS Design Awards 每日最佳网站同等设计品质。
+ 创意自由度：将浏览器视作交互式艺术画布，跳出传统布局框架，追求先锋视觉风格、实验性排版、流畅物理动效、极具冲击力的文字版式。
+ 沉浸式体验：融合代码、高级渲染逻辑，打造统一完整的精品页面，做出突破常规 UI 认知、令人惊艳的数字交互体验。

## 连接兼容性

+ 所有用户可配置连接默认同时支持 SSL/TLS 安全模式与非 SSL/TLS 明文模式；不得把 SSL/TLS 写死为唯一可用模式，也不得默认拒绝协议明确提供的明文连接。
+ 当协议提供跳过证书验证的显式选项时必须支持该选项并保留用户选择，同时在界面和文档中明确提示中间人攻击风险；不得静默启用、静默升级或替用户改写连接安全策略。
+ 新增或修改连接功能时，测试必须覆盖安全连接、明文连接，以及协议支持时的显式跳过证书验证模式。

# Avoid instruction-to-output leakage

Distinguish instructions from deliverable content. Embody the requirements; never restate them unless explicitly requested.


# 本地部署测试流程
1. 列出所有需要进行测试的条目，额外添加一些基础访问测试
2. 重新本地部署，获取登录用户名密码
3. 使用外部浏览器或者直接使用http接口访问进行逐项测试,本地部署允许创建测试数据来进行。不要使用内部浏览器。测试数据在测试后保留。
4. 保留当前的部署，生成测试报告。

# 基本要求
+ 当进行修改时，要在保证正确的前提下选择最小改动。
+ 当玩家对ai生成内容纠错时，文本或注释中多写正向引导，直接移除错误内容的所有信息（不写入注释）。
+ 进行bug修复时，要求在附近简要注明修复的问题和修复的方式。
</INSTRUCTIONS>
<environment_context>
  <cwd><ScriptBoard repository root></cwd>
  <shell>powershell</shell>
  <current_date>2026-12-02</current_date>
  <timezone>Asia/Shanghai</timezone>
  <filesystem><workspace_roots><root><ScriptBoard repository root></root></workspace_roots><permission_profile type="disabled"><file_system type="unrestricted" /></permission_profile></filesystem>
</environment_context>
~~~

</details>

> $worktree-task 下载netcatty github项目，你参考对比下其实现代码和ui，对scriptboard 写一个优化方案，我的目标是实现一个支持远程访问的netcatty web版

<details>
<summary>worktree-task 技能原文</summary>

~~~text
<skill>
<name>worktree-task</name>
<path><local worktree-task skill file></path>
---
name: worktree-task
description: Use when completing a repository change in an isolated Git worktree, consolidating its task changes into one commit, and merging it back to the starting branch.
---

# Worktree Task

Complete the requested change in a temporary worktree, then integrate it safely into the branch that was current when the task began.

## Rules

- Capture the original checkout, branch, and revision once; never re-infer the integration target.
- Refuse an active Git operation. If the original checkout is dirty, warn that its uncommitted changes will not enter the worktree, preserve them untouched, and proceed from the current branch's latest commit by default.
- Place the worktree at `../worktrees/<projectName>/<task-slug>` relative to the repository root, unless repository instructions override it.
- Perform all modification and verification work inside the worktree.
- Keep a task document under `docs/worktree-tasks/<task-slug>/` inside the worktree and include it in the task commit, so it survives integration and worktree cleanup.
- Sanitize every document tracked by Git or being added to Git, including existing unchanged documents. Replace sensitive data such as private personal details and credentials with descriptive placeholders while preserving meaning.
- Use repository-relative paths in persisted documents and express worktree locations relative to the repository root. Never persist local absolute paths, including in quoted user input or Markdown links. Use descriptive placeholders for paths outside the repository and `$skill-name` for local skill references. Tool calls and safety checks may use absolute paths internally.
- Do not perform remote operations or rewrite existing original-branch history unless explicitly requested.
- For merge and cleanup confirmation, use `request_user_input_async` when available and permitted; otherwise ask in chat. Ask one short, direct question with the action choices. One explicit confirmation may approve both merging and the listed cleanup; the original task request alone is not approval.
- Preserve the task branch and worktree whenever a safety check or integration fails.

## Task Document

Use `docs/worktree-tasks/<task-slug>/README.md` by default, with the same task slug as the worktree. Create it before implementation. Keep the input record complete and the plan and results concise:

- **Original user input:** Record the full text of every task-related user message in chronological order, including introductory guidance, skill invocations, constraints, and follow-up corrections. Preserve the original wording and formatting, applying only the sanitization above. Append later messages in full.
- **Brief task plan:** Record the intended approach and main steps; update it when the approach changes.
- **Result and changes:** After implementation, summarize the actual completion status, changed files and behavior, verification results, and any remaining work or limitations. If work stops early, record partial progress accurately.

Before each commit, check the input record against the user messages, finalize the result section, and review all Git-tracked documents and documents being added for sensitive data and local absolute paths, including quoted input and link targets. If synchronization changes the implementation or verification results, update the document in the synchronization commit. Preserve the document with the task changes and include its path in the final report.

## Workflow

1. Check the repository state and refuse conflicting worktree paths or branches. Record any original uncommitted state so it can be protected and verified later.
2. Create a uniquely named task branch and worktree from the captured original branch's latest commit. Create the task document with the sanitized user input and brief plan.
3. Establish a clean baseline, implement the task, and verify it. Complete the task document's result section, then consolidate all task changes, including the document, into one commit before synchronization unless the user or repository policy requires multiple commits.
4. Merge the latest local original branch into the task branch. Resolve conflicts only in the worktree, then verify and commit the synchronized result.
5. Confirm the original checkout is still on the captured branch, its committed HEAD is unchanged since synchronization, and any pre-existing uncommitted state remains intact. If HEAD advanced, repeat synchronization; stop after three races.
6. Show the target branch, task commit, change summary, verification results, any original uncommitted state, and proposed cleanup items once; reuse this summary if already shown. Ask directly whether to merge and clean up, merge and keep, or defer.
7. Only after confirmation, merge the synchronized task branch back without creating an additional integration commit when possible. If integration would overwrite uncommitted state, preserve the worktree and report that integration is pending instead.
8. Verify the committed trees match, checks pass, the original branch contains the consolidated task commit, and pre-existing uncommitted state was preserved.
9. After successful integration verification, remove this run's clean worktree, task branch, and disposable temporary files covered by the cleanup approval, after proving needed content is preserved. Reuse combined approval from step 6 without asking again. If only merging was approved, retain these items until the user approves cleanup; request further confirmation for any additional cleanup items.

Report the resulting branch, commit, verification, cleanup state, and task document path.
</skill>
~~~

</details>

> 还有其官方数据库和监控插件

> 是不是应该有一个主机管理和端口转发

> 你继续对照，分析所有优化点，生成一个一个阶段全部修改完成的计划，主要不要过于加强安全防御

> 还有也看看其自动更新功能

> 重新review下，创建一次全部完成，不分阶段的计划

> 不用测另一台设备上连接，因为这个项目是支持web访问的

> 按计划全部修改完成吧

> 先全部修改完成，只做必要测试（尽量减少复制测试）

> 先保留功能分支和工作树，使用本机部署试用

> 你使用chrome插件，模拟正常用户操作使用使用全部功能。主机方面可以用 ssh botyun配置测测

> 允许在botyun上安装东西 docker等

> 同意将 botyun 现有 root 私钥保存到这份本机 ScriptBoard 测试部署，用 root 身份从网页连接

> 写一个优化方案

> 全部优化下吧

> 允许在botyun上部署测试

> 允许在botyun上更新替换（或者卸载重新安装）

> 保留现有路由，使用 SSH 转发入口

> 使用ip方式访问吧，别修改nginx了

> 可以，按这个进行优化吧

> 不要 **普通账号运行的单进程模式**

> 你还是继续分析，怎么降低web和broker的内存占用吧

> 按计划 全部实现吧

> 都修改了什么？优化情况如何？继续搜搜还有优化空间吗

> 写一个一次性全部修改好的方案

> 全部修改，并重新部署测试

> 本地部署用户名密码是啥

> 概览页和主机管理页，端口转发页的ui很奇怪，参考其他页签修改下

> review其所有操作逻辑，重新根据操作重新设计ui

> SSH身份的操作修改下；ssh监控页你怎么藏起来了

> ssh监控页页优化下ui

> 去掉工作流全部功能，去掉概率中的添加机器连接远程scriptboard的全部功能；按预览html进行实现吧

> 一并移除流程卡片

> 继续优化下新增页面的弹窗，改为项目风格一致的抽屉ui

> 忽略

> 应该允许数据库配置等利用ssh跳转

> 你来以用户角度全部走一遍所有操作，review下，看看有啥问题

> 全部优化

> 合并到main全部提交推送，然后在botyun上部署测试测试

> 合并推送到 dev（推荐）

> 你怎么发了pr？删除，直接合并即可

## 计划

对照 Netcatty 及官方 Database、Monitor 插件，在一个版本中实现[整版实施计划](implementation-plan.md)。选型依据和上游源码索引见[功能对照与架构方案](optimization-plan.md)。开发和验证共用本机测试部署。

试用后，逐项对照 Chrome 操作记录和当前代码，为已复现的问题明确修法，为依赖浏览器或受管安装的项目明确验收条件。

下一次实现按[受管工作台内存优化实施方案](managed-memory-implementation.md)统一交付，沿用现有服务分工，整批验收 Web 页面、监控、SSH 终端和 SFTP 文件传输。

将 SSH 监控放回远程导航，按跨主机对比和单机诊断组织操作。主机管理区分 SSH 主机和身份，为身份名称和凭据提供独立操作。

移除工作流、面板流程卡片和远程 ScriptBoard 节点注册及轮询；远程工作台的表单复用项目抽屉样式，验证保留的本机与 SSH 入口。

在数据库新增与编辑抽屉选择 SSH 跳板，复用主机管理中的连接链及现有数据库拨号。验证直连、跳板和修改后的连接路径。

以外部 Chrome 走查全站入口，在本机受管部署和独立测试数据上执行跨页任务，记录可复现的问题与实际验证范围。

按全站复核报告修复九项问题，用原复现路径验证远程文件、数据库、日志及 Git 登记。

## 结果

- 主机管理接入可复用身份、主机指纹、OpenSSH 导入预览与跳板链。网页终端支持交互、标签与分屏、刷新续接、布局和命令片段。
- SFTP 支持双栏、终端侧栏、分块上传、目录下载、跨主机复制和带版本校验的编辑。转发规则覆盖浏览器站点、设备 CLI、服务端本地、反向和动态 SOCKS。
- 数据库页可关联 SSH 主机。MySQL/MariaDB、Redis 复用既有管理器，PostgreSQL 增加对象浏览与只读 SQL。Linux 和 Windows 主机可加入机器概览，支持后台采样、告警和按需查看详情。
- 受管更新可后台准备，导航与更新页共享进度。安装前检查活动作业并显示受重启影响的终端、文件传输及转发，沿用签名验证、快照和回滚。
- 主要实现位于 `internal/remoteworkspace`、`internal/privilegebroker`、`internal/web`、数据库管理器和 `internal/update`。随版 CLI 位于 `cmd/scriptboard`，中英文 README 已同步。

### 本机必要测试

| 检查 | 实际结果 |
| --- | --- |
| Web 与终端 | 外部 Chrome 登录工作台，与本机 SSH 测试服务交互，刷新后续接同一 shell 并回放输出。桌面及 390 像素窄屏可用。 |
| 文件与转发 | SFTP 上传后下载比对内容，目录下载返回 ZIP。浏览器从独立域名访问转发站点并通过应用 WebSocket 收发消息。本机端口、反向、SOCKS 与 CLI 均实际传输流量。 |
| 连接选项 | CLI 验证 WS、使用私有 CA 的 WSS、显式跳过校验的 WSS；转发站点验证 HTTPS 上游两种证书模式。PostgreSQL 驱动通过本机协议测试服务执行只读查询，覆盖直连明文和 SSH 下两种 TLS 模式；Redis 三种传输模式通过定向回归。 |
| 数据库工具与后台操作 | MySQL 客户端 TLS 握手和认证包序号通过协议测试。后台数据库操作授权以及恢复失败后使用安全备份回滚，通过已有定向用例验证。 |
| 监控与 Broker | Linux、Windows 采集命令分别在本机 WSL 和 PowerShell 执行。SSH 测试目标通过共享采样与告警流程。Broker 通过真实本机套接字验证跳板配置导入、事务回滚及更新维护期间的写入控制。 |
| 自动更新及构建 | 使用签名版本测试清单验证版本检查、两个请求共用后台准备和下载错误反馈。更新锁及快照失败时停止切换通过定向用例。Web、Broker 构建及前端脚本语法检查通过。 |

按用户选择，保留功能分支、工作树、本机部署和测试数据供试用，合并暂缓。随后使用 Chrome 扩展在真实 SSH 主机上验证了 MariaDB 备份恢复、三种数据库的连接模式、SFTP 和容器启停。操作证据、复现问题和更新验证范围见[Chrome 远程工作台试用报告](chrome-trial.md)。

[试用后优化方案](trial-optimization-plan.md)记录了远程错误、SFTP 重试、主机分组、监控和自动更新的改动建议与验收条件。此次交付为方案文档。

试用后的改动已实现。SFTP 保留冲突草稿和原传输目标，主机筛选稳定分组，监控回显静默、通知与全屏状态，更新页面按构建能力显示入口。浏览器验收和远端部署结果见[试用报告](chrome-trial.md)。

botyun 的原受管实例已升级到 `60f08cb`。ScriptBoard 在 TCP 41888 直接提供 HTTPS，公网 Chrome 已打开登录页。原帐号和运行记录保留，现有 Nginx 路由继续使用原配置。

后续[受管部署优化方案](optimization-plan.md#部署模式与空闲内存提案)记录了 Runner 空闲退出设计。[Web 和 Broker 的内存实测](optimization-plan.md#web-和-broker-的内存实测)给出服务器基线，以及启动依赖、页面模板、静态资源和终端回放的本地对照结果。

### 受管内存优化交付

Web 和 Broker 常驻。Broker 与 Runner 各自装配，构建依赖检查阻止两者重新引入 Web。65 个页面模板在首次访问时解析，CSS、JS 与内容摘要使用构建产物。生成脚本由 `go generate ./internal/web` 执行，测试会检查产物与源码一致。SSH 会话按绝对偏移读取最近 256 KiB 的环形缓冲。

受管 Runner 在握手、任务执行或输出收尾期间保持运行，默认空闲五分钟退出。客户端仅在提交任务前重新连接。Linux systemd 实测两项独立任务各执行一次，退出码、末行输出正常，两次唤起使用不同 PID。Windows 验证了命名管道和按需启动策略，真实服务管理器的退出与重启仍需在受管 Windows 安装上复核。

本机保留试用部署，使用 HTTP 实际登录后打开主机、转发、监控和数据库四页。通过 botyun 的测试 SSH 账户产生超过 300 KiB 输出，从最近 256 KiB 的绝对偏移续读并核对末尾内容；同一终端保持连接时通过 SFTP 读取既有文件。定向回归覆盖模板并发首次访问、静态资源缓存指纹、终端回绕和 Runner 提交确认丢失。

12 月 3 日空闲复测中，Web 与 Broker 合计 PSS 为 53.34 MiB。[下一次实施方案](managed-memory-implementation.md)已记录本机对照结果、文件流协议和整批验收条件。该基线的部署代码为 `86c7fab`。

本轮页面调整对照既有页签的页首、列表和操作层级，覆盖概览、主机、端口转发及窄屏操作。

### 工作台活跃负载优化与验收

Web 直接响应嵌入的资源字符串，各页在首次打开时装配引用的公共模板。机器概览读取最后一个采样，监控页按游标每批取最多四台主机的增量。终端沿用 Broker 的回放窗口，Web 直接转发已有 JSON。文件控制操作保留原接口，上传、下载与跨主机复制通过有界二进制流传输。连接中断时清理暂存文件，编辑提交应答丢失时先核对目标。

| 同一输入 | 基线 | 本轮测量 |
| --- | ---: | ---: |
| 主 CSS / 布局 worker 响应分配 | 647,713 / 4,792,881 B | 528 / 528 B |
| 65 页全部解析后保留的 Go 堆 | 7.50 MiB | 6.84 MiB |
| 32 台主机各 240 点的概览响应 | 740,833 B | 6,625 B |
| 256 KiB 终端回放帧的 Web 转发准备 | 324,762 B | 242 B |

终端的新旧编码路径在同一 Windows amd64 基准进程中测量。静态资源和模板的旧值来自实施方案记录的同机基线。静态资源另经实际 HTTP 核对带版本与无版本地址的字节、MIME 和缓存头。

本机 WSL 受管部署分别运行独立 Web 和 Broker。两版使用相同状态、页面、顺序、文件和 SFTP 夹具；单路上传并下载，约每 15 ms 读取各进程 PSS。下表为单轮实测。

| 文件 | 版本 | 上传 / 下载 MiB/s | Web / Broker 峰值 PSS MiB |
| --- | --- | ---: | ---: |
| 256 KiB | 基线 | 0.64 / 1.28 | 108.81 / 27.05 |
| 256 KiB | 本轮 | 0.61 / 0.90 | 100.98 / 25.76 |
| 4 MiB | 基线 | 1.04 / 2.31 | 154.65 / 27.86 |
| 4 MiB | 本轮 | 1.16 / 5.11 | 101.97 / 27.13 |

登录并打开相同页面后，传输前 Web / Broker PSS 分别为 103.36 / 25.86 MiB 和 100.80 / 25.37 MiB。随后两版完成的操作数量不同，回收后的短时读数不用于估算常驻内存。

外部 Chrome 通过 botyun 测试身份产生超过 300 KiB 的 SSH 输出，核对 262,144 字节回放窗口、尾部续接和最后一帧。浏览器上传文件后双栏跨主机复制，仅发出一次复制控制请求，下载验证 154,000 字节完全相同。另验证目录 ZIP、版本冲突、取消后旧文件与临时文件、真实监控采样和静默回显。Windows 命名管道和 Linux Unix socket 均通过文件握手、旧版明确拒绝、上传下载与截断测试。本机保留受管测试入口 `http://127.0.0.1:8561`。

### 概览、主机管理与端口转发的操作审查

| 操作 | 调整后的入口和反馈 |
| --- | --- |
| 判断机器状态，深入定位异常 | 概览先显示机器总数，再并列展示受管节点与已启用监控的 SSH 主机。卡片显示指标、状态和采样时间，分别进入节点详情或对应主机的 SSH 监控。SSH 更新失败时保留已有数据。 |
| 登记主机、管理身份、批量导入导出 | 主机清单页首集中提供新建、SSH 身份、导入 OpenSSH 和导出 JSON。搜索、收藏、最近连接和分组直接作用于清单。 |
| 从主机发起工作 | 已登记指纹的主机可从行内打开终端或文件。首次确认指纹、停用状态和常规连接分别呈现。编辑、复制、测试、删除、数据库、监控、按主机查看转发规则位于对应主机的操作菜单。 |
| 继续终端与文件任务 | 进入终端时恢复已有布局，选中目标主机的会话，没有可用会话时建立连接。连接、重连、分屏、片段、外观、搜索、复制粘贴、文件侧栏和关闭标签在终端内使用。文件入口直接打开 SFTP，可切换双栏。 |
| 新建与修改转发规则 | 独立规则页按主机和状态筛选。创建表单依据本地、反向、SOCKS、设备 CLI 或浏览器站点显示监听端、目标端及适用的 HTTP / HTTPS 和证书字段。修改运行中规则时，提交按钮明确显示“保存并停止”。 |
| 启停规则和处理错误 | 表格显示实际监听地址、目标、状态与失败原因。运行中可停止，失败可重试，自动重连失败时也可停止重连。CLI 票据、浏览器访问入口随运行状态出现。规则、主机与身份的保存错误在原表单展示并保留输入。 |

本机在 8561 端口使用原测试数据重新部署。外部 Chrome 验证概览跳转、搜索、主机编辑、真实 SSH 和 SFTP、按主机筛选规则、五种类型的表单、实际端口分配与停止、端口占用后的重试和停止重连，以及失败表单的修正。1440 和 390 像素宽度核对了三页布局；窄屏规则以带字段名的纵向行呈现。定向 Go 检查覆盖概览权限与节点、模板解析和资源包内容。

### SSH 监控与身份

- 远程侧栏直接打开 SSH 监控。全部主机可切换指标卡片和表格，多机 CPU 趋势按采样时间对齐。选中主机可查看 CPU、内存、磁盘、累计收发及采样时间，配置阈值、静默告警和打开该主机的诊断。
- 主机管理的「SSH 身份」清单显示关联主机。重命名只更新名称，更换凭据只更新密文。使用中的身份显示关联对象，空闲身份可确认删除。
- 本机受管部署保留在 8561。外部 Chrome 验证侧栏、全屏、表格、390 像素布局、真实 SSH 采样与进程查询；临时启用本地 SSH 测试主机，对照两台主机趋势后恢复原采样开关。一次性测试身份通过新建、改名、更换凭据、取消删除及确认删除。
- 定向测试验证改名保留密文、更换凭据保留名称、已删除身份无法被旧表单恢复，以及监控游标、导航和嵌入资源一致性。

### 移除编排与远程实例接入，统一远程抽屉

- 移除可视化工作流、面板流程卡片及对应的路由、执行器、订阅、编辑器资源。普通面板操作按钮和快捷执行继续使用。升级后，数据库中的旧记录原样保留；历史编排运行只读，混合导出中的普通卡片仍可导入。
- 概览展示本机和已开启采样的 SSH 主机。远程 ScriptBoard 节点注册、访问令牌、状态导出与后台拉取均已移除。
- 主机、SSH 身份、端口转发、终端、SFTP、数据库和监控共用右侧表单抽屉。表单正文独立滚动，操作区固定，支持 Esc、关闭按钮和点击遮罩。
- 本机受管测试部署使用原数据。外部 Chrome 验证概览到本机详情和 SSH 监控的跳转、10 个退役入口返回 404，以及长表单错误回显、Esc 焦点恢复、遮罩关闭和测试身份新建与删除。1440×900 与 390×640 下核对抽屉位置和操作区。定向 Go 测试覆盖更新后的后台启动、混合面板导入、数据库升级、本机概览、面板配置下载与静态资源同步。

### 数据库连接的 SSH 跳板

- 在 MySQL/MariaDB、Redis 的新增和编辑抽屉中，地址与端口下方可选择直连或已登记的 SSH 主机。编辑时回显所选跳板，旧表单未提交跳板字段时沿用原路径。PostgreSQL 新建连接默认直连。
- 本机受管部署 `127.0.0.1:8561` 保留测试连接。使用外部 Chrome 新建 MariaDB 11.8 和 Redis 8.0 连接，经本地 SSH 测试主机验证 CA 后，分别执行 SELECT 和读取 Redis 键。两处数据库测试端口均无法从 Web 所在的 WSL 直接连接。
- 编辑 Redis 实例切回直连明文，再切回 SSH 并显式跳过证书验证，两次连接测试通过。通过 PostgreSQL 抽屉保存 SSH 配置后，在 PostgreSQL 协议测试服务执行 `SELECT 1` 得到 `1`。
- 定向回归测试覆盖同时保存实例与路由、省略字段保留既有跳板、无效跳板整笔回滚及显式恢复直连。

### 用户操作复核

[全站用户操作复核](user-journey-review.md)记录页面、真实操作、问题复现和验收条件。

### 全站复核问题修复

修复远程文件保存、查询结果与导出、主机筛选和草稿、数据库配置抽屉、PostgreSQL 只读查询、Redis 键列、中文警告级别和 Git 登记状态。中英文 README 已更新。本机受管部署保留测试数据，九项问题的原始复现及[修复复测](user-journey-review.md#修复复测)可在同一报告中对照。

同步本地 dev 的 MCP 设置更新后，账户和 MCP 设置复用按需加载的连接选项模板。

### 合并及服务器验收

目标分支为 dev。PR #3 已关闭，改为直接快进并推送 dev。使用 botyun 原受管部署和 HTTPS IP 入口核对服务、登录与工作台访问。
