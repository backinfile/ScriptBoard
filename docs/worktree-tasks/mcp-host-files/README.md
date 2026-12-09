# MCP 主机文件授权

## 原始输入

````text
# AGENTS.md instructions for [repository root]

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
</INSTRUCTIONS><environment_context>
  <cwd>[repository root]</cwd>
  <shell>powershell</shell>
  <current_date>2026-12-09</current_date>
  <timezone>Asia/Shanghai</timezone>
  <filesystem><workspace_roots><root>[repository root]</root></workspace_roots><permission_profile type="disabled"><file_system type="unrestricted" /></permission_profile></filesystem>
</environment_context>
``

````text
Scriptboard 的 MCP 接口缺少 Broker 主机文件授权 怎么回事  $worktree-task
``

````text
<skill>
<name>worktree-task</name>
<path>$worktree-task</path>
---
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
- For implementation, merge, and cleanup confirmation, use `request_user_input_async` when available and permitted; otherwise ask in chat. Ask one short, direct question with the action choices. One explicit confirmation may approve both merging and the listed cleanup; the original task request alone is not merge or cleanup approval.
- Preserve the task branch and worktree whenever a safety check or integration fails.

## Task Document

Use `docs/worktree-tasks/<task-slug>/README.md` by default, with the same task slug as the worktree. Create it before implementation. Keep the input record complete and the plan and results concise:

- **Original user input:** Record the full text of every task-related user message in chronological order, including introductory guidance, skill invocations, constraints, and follow-up corrections. Preserve the original wording and formatting, applying only the sanitization above. Append later messages in full.
- **Brief task plan:** Record the intended approach and main steps; update it when the approach changes.
- **Result and changes:** Summarize the actual completion status, changed files and behavior, verification results, and any remaining work or limitations. If work stops early, record partial progress accurately.

Before each commit, check the input record against the user messages, finalize the result section, and review all Git-tracked documents and documents being added for sensitive data and local absolute paths, including quoted input and link targets. If synchronization changes the implementation or verification results, update the document in the synchronization commit. Preserve the document with the task changes and include its path in the final report.

## Workflow

1. Check the repository state and refuse conflicting worktree paths or branches. Record any original uncommitted state so it can be protected and verified later.
2. Create a uniquely named task branch and worktree from the captured original branch's latest commit. Create the task document with the sanitized user input and brief plan.
3. For a plan-only request, finish and record the plan, then ask whether to implement it in this worktree. Wait for explicit approval to continue on the same branch and worktree; if deferred, preserve the plan and worktree and stop here. Once implementation is authorized, establish a clean baseline, implement the task, and verify it. Complete the task document's result section, then consolidate all task changes, including the document, into one commit before synchronization unless the user or repository policy requires multiple commits.
4. Merge the latest local original branch into the task branch. Resolve conflicts only in the worktree, then verify and commit the synchronized result.
5. Confirm the original checkout is still on the captured branch, its committed HEAD is unchanged since synchronization, and any pre-existing uncommitted state remains intact. If HEAD advanced, repeat synchronization; stop after three races.
6. Show the target branch, task commit, change summary, verification results, any original uncommitted state, and proposed cleanup items once; reuse this summary if already shown. Ask directly whether to merge and clean up, merge and keep, or defer.
7. Only after confirmation, merge the synchronized task branch back without creating an additional integration commit when possible. If integration would overwrite uncommitted state, preserve the worktree and report that integration is pending instead.
8. Verify the committed trees match, checks pass, the original branch contains the consolidated task commit, and pre-existing uncommitted state was preserved.
9. After successful integration verification, remove this run's clean worktree, task branch, and disposable temporary files covered by the cleanup approval, after proving needed content is preserved. Reuse combined approval from step 6 without asking again. If only merging was approved, retain these items until the user approves cleanup; request further confirmation for any additional cleanup items.

Report the resulting branch, commit, verification, cleanup state, and task document path.

</skill>
``

```text
要求mcp能操作所有操作，进行修改并完整测试
```

```text
<environment_context>
  <current_date>2026-12-09</current_date>
  <timezone>Asia/Shanghai</timezone>
  <filesystem><workspace_roots><root>[visualization workspace]</root></workspace_roots><permission_profile type="disabled"><file_system type="unrestricted" /></permission_profile></filesystem>
</environment_context>
```

```text
修复全部内容，重新测试
```

```text
合并到 dev 并清理任务工作树和分支
```

## 计划

修复 OAuth 调用与 Broker 的主机文件授权链。在 MCP 提供已有主机文件功能，沿用固定角色、受保护路径、近期认证和文件业务规则。验证真实 Broker、OAuth 和现有 Web 行为，再按仓库流程运行完整测试与本地部署。

复测阶段修复分段传输、Windows SCM 测试清理边界、SQLite 取消查询时的结果集泄漏和 Broker 审计写入竞态，再重新执行本地部署和全量验证。

## 结果

- Broker 独立验证 MCP OAuth 令牌、当前角色和授权范围。已发布快捷运行的 Broker 校验绑定到登记的脚本及工作目录。
- MCP 新增 21 项主机文件工具。文件写入单独授权，移动、改权限和批量清理要求近期认证。
- 共用 Web 和 MCP 的文件业务流程，修复回收站覆盖恢复的审计事务顺序、日志轮询以及 Linux 上传交换目录权限。
- Linux 全量测试、竞态门禁、Chromium 回归和独立部署的 HTTP 验证已通过。Windows Web 包 507 项分为 5 组后通过，其余包通过。首轮 SCM 门禁在后续复测中使用管理员令牌完成。
- 改动已验证。用户确认合并到 `dev` 并清理任务工作树与分支。本地测试实例与样本保留。见 [本地测试报告](../../test-reports/MCP-HOST-FILES-2026-12-09.md)。

### 复测

- 新增分段上传，保留普通小文件上传入口。已完成的上传可交给批量上传或带摘要校验的文本保存，ZIP 可按偏移量读取。
- 分段句柄绑定当前 OAuth 令牌族，刷新后可续传，相同分段可重试。运行目录隔离暂存文件，传输过期时清理。
- 修正 SCM 门禁的测试服务清理条件，管理员真机门禁通过。WSL 三进程部署与原数据保留，完成分段传输与原功能 HTTP 复测。
- 升级 `modernc.org/sqlite` 到 `v1.40.1`，处理查询取消时遗留的数据库句柄。Windows 原复现用例连续 10 次通过，最终 Web 508 项及其余 Go 包通过。
- 审计事务先取得 SQLite 写锁，再读取链尾。双连接回归验证另一个连接无法插入到进行中的审计事务之前。
- 最终版本通过 Linux 全量测试和竞态门禁、Windows 508 项 Web 分组及其余 Go 包、Chromium、Windows SCM 门禁和 WSL 原生三进程 HTTP 复测。所有测试服务按各自流程收尾，WSL 部署与数据保留。
