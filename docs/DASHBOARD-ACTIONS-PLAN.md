# 面板操作卡片与脚本类型扩展实施计划

状态：待评审（v2，2026-09-15 修订：四档可见性、流程图卡片、AI 配置导入）

## 1. 目标

三个相互独立的部分：

- **A. 面板操作卡片**：自定义面板的卡片在"数据绑定"之外获得"事件响应"能力。操作分两类：**服务端动作**（触发快捷执行项，经 ScriptBoard 执行链路）与**浏览器动作**（访客浏览器直连目标 URL，服务端不参与）。面板可见性扩展为四档：不公开 / 公开只读 / 公开可操作（Key 门控）/ 匿名可操作（仅浏览器动作）。
- **B. 流程图卡片**：新卡片类型 `flow`。用户提交一份流程配置（YAML），服务端解析出节点 DAG 并展示；执行时实时展示每个节点状态；节点与流程均可声明 post 步骤，在成功、失败或无论如何时执行清理。语义参照 GitHub Actions：`needs` 依赖图、[可视化图中图标表示节点状态、连线表示依赖](https://docs.github.com/actions/managing-workflow-runs/using-the-visualization-graph)、[`if: always()` 清理步骤与 post-job 钩子](https://github.com/orgs/community/discussions/165508)。
- **C. Node.js 脚本类型**：新增 `.js` 脚本类型，默认使用 Node.js 作为执行器。

A、B 共用配置导入导出与 AI 配置说明文档：面板配置（含卡片、actions、flow）可整体导出为文件，用户可将说明文档喂给 AI 生成配置后导入。

交互视觉稿：`.scratch/dashboard-actions-preview.html`（单页、贴合现有管理页架构）。

## 2. 产品范围

### 2.1 本次包含

**A. 操作卡片与四档可见性**

- 既有卡片类型在 `config_json` 追加 `actions` 数组。action 字段：稳定 ID、文案、类型、目标、确认开关与文案、样式（普通/主色/危险）、允许公开触发。
- action 类型两种：
  - `quick_run`：服务端动作，绑定已发布快捷执行项，走 `runcontrol` 链路。
  - `browser_http`：浏览器动作，配置 HTTP method + URL + 可选静态请求头；由访客浏览器直接 fetch，ScriptBoard 服务端不参与、不代理、不记录目标。可选"访客凭据"字段：凭据由访客在自己浏览器输入并仅存 localStorage，永不提交服务端（HA 长期令牌场景）。
- 可见性四档（`visibility` 列，取代 `is_public`）：

| 档位 | 查看 | 可出现的按钮 |
|---|---|---|
| `private` 不公开 | 登录 + 角色 | 全部 action（执行需 `PermissionExecute`） |
| `public_read` 公开只读 | slug 匿名 | 无（现状不变） |
| `public_operate` 公开可操作 | slug 匿名 | 标记"允许公开"的 action，触发需面板访问 Key |
| `anonymous_operate` 匿名可操作 | slug 匿名 | 仅限 `browser_http` action，无需 Key |

- `public_operate` 面板访问 Key：生成/轮换/撤销、密封存储、只显示一次、恒定时间比较、10 次失败锁定 15 分钟、审计归属 Key 标识。
- `anonymous_operate` 约束：`browser_http` 配置（method/URL/请求头）会出现在公开页 HTML 中，因此**禁止携带任何静态秘密**；敏感凭据一律走"访客凭据"模式。管理页明确提示此约束。服务端对匿名页不开放任何执行端点——该档位下 ScriptBoard 只是静态页面分发者。
- 面板与卡片配置导出/导入扩展覆盖 actions 与 flow。

**B. 流程图卡片**

- 新卡片类型 `flow`（需重建卡片表扩展 CHECK 枚举，见 4.4）。
- 配置来源：卡片编辑抽屉内粘贴 YAML / 从文件导入 / 按 AI 配置说明生成后导入。服务端解析、校验、存规范化 JSON 于 `config_json`。
- 节点字段：`id`、`name`、`needs[]`、`run`（快捷执行项引用）、`confirm`、超时。流程级与节点级 `post` 步骤：`when: on_success | on_failure | always`，语义对照 [`if: always()`](https://stackoverflow.com/questions/58858429/how-to-run-a-github-actions-step-even-if-the-previous-step-fails-while-still-f) 与 [post-job 清理钩子](https://github.com/actions/runner/issues/292)。
- 渲染：DAG 节点图。节点图标表示状态（排队/执行中/成功/失败/跳过），连线表示 `needs` 依赖；执行中节点脉冲动画；失败节点触发其 `post` 与流程级 `post` 的展示。
- 执行：点击"运行流程"由服务端按拓扑序编排，逐节点调用 `runcontrol.Start`，等待上一节点结束后推进；节点状态经 SSE 实时推送到登录页；公开页不出现运行按钮（一期流程卡不参与公开触发）。
- 编排引擎优先评估复用 `internal/workflow`（已有 workflow_executor）；若其语义与"快捷执行项编排"差异过大，则在 `customdashboard` 内实现一个最小拓扑执行器，不新造通用编排平台（CONTEXT.md 边界）。

**C. Node.js 脚本类型**

- `.js` 进入执行器链：Windows `node.exe`，其他平台 `node`；一次性执行、快捷执行、文件页运行、高亮、doctor 全链路生效。

**配置说明文档（AI 友好）**

- 新增 `docs/DASHBOARD-CONFIG-FORMAT.md`：完整字段表、JSON Schema、三个端到端示例（纯数据面板、带操作按钮、流程图）、常见错误表。用户把该文档交给 AI 即可生成可导入的配置文件。导入端做完整服务端校验，不信任 AI 输出。

### 2.2 本次不包含

- 受控 HTTP POST 服务端动作（直连 HA REST 等）。出站策略限定公网 GET（ADR 0140）；智能家居场景由 `browser_http`（浏览器与 HA 同网段时直连）或 `quick_run` 包装脚本覆盖。
- 流程卡片的公开触发、`browser_http` 类型流程节点、节点参数透传、并行度控制。
- Sections 分区布局、拖拽排序、自由画布、开关/滑块控制组件。
- 公开页 SSE（公开页执行状态走快照轮询）。

## 3. 现状与落点

### 3.1 自定义面板

- 数据模型：`internal/customdashboard/manager.go:32-56`。卡片公共字段独立列，类型专属配置进 `config_json`；actions 直接放入，flow 规范化定义也放入。
- 卡片类型枚举同时存在于 Go 常量与 DB CHECK（`manager.go:58-67`）。新增 `flow` 类型需要一次重建表迁移（有 ≤33→34、≤43 两次先例，`apply.go:327-376`）。
- 渲染：管理/监控/公开三视图共用 `custom-dashboard.html`，按 `PublicView`/`MonitorView`/`CanManage` 分支（`web_custom_dashboards.go:80,120,133`）。公开净化在 `GetPublicDashboard`（`manager.go:335-356`）。
- 抓取：服务端 ticker，快照写 `snapshot_json`；出站 `outboundpolicy` GET-only、公网-only。
- 导入导出现成：`custom_dashboard_transfer.go`，actions/flow 随 `config_json` 透传，`quickRunId` 按名称重映射（参照 `remapCustomDashboardMonitorConfig`）。
- 执行链路：`runcontrol.Controller` 已注入 `web.App`；fetch+CSRF 范本 `app.js:9144`。

### 3.2 流程编排

- `internal/workflow` 已有可视化编排与 `workflow_executor.go`，先评估复用；流程卡片只需要"按 DAG 顺序启动快捷执行项并回收状态"的子集能力。
- Run 状态推送沿用 `runmanager.FollowEvents` SSE（`app.go:3092`）。

### 3.3 脚本类型

- 执行器链 `resolveExecutors`：`internal/runmanager/manager.go:1466`（Windows `:1482`，非 Windows `:1493`）；一次性执行白名单 `:338`。
- 语言列表 `internal/quickrun/source.go:21`；文件判定 `internal/web/app.go:5052`；高亮 `app.go:5061`；doctor `internal/doctor/doctor.go:355`。
- Windows 上 `.js` 关联 WSH 但架构始终显式调执行器路径，无文件关联风险；`.js` 不设 `batch` 标记。

## 4. 领域模型与数据

### 4.1 术语（CONTEXT.md 新增/修订）

- **面板操作（Dashboard Action）**：附着在数据卡片上的具名按钮。分服务端动作（`quick_run`）与浏览器动作（`browser_http`）；后者由访客浏览器直连目标，服务端不持有其凭据、不记录其内容。
- **面板可见性（Dashboard Visibility）**：`private` / `public_read` / `public_operate` / `anonymous_operate` 四档，取代 `is_public`。
- **面板访问 Key（Dashboard Access Key）**：`public_operate` 面板触发服务端动作的凭据，密封存储、只显示一次、可轮换；审计以其公开标识归属。
- **访客凭据（Visitor Credential）**：`browser_http` 动作的可选秘密字段，由访客在自己浏览器输入并仅存 localStorage；ScriptBoard 服务端从不接收或存储。
- **流程卡片（Flow Card）**：以流程配置定义节点 DAG 的卡片；节点绑定快捷执行项，按 `needs` 拓扑执行；节点与流程可声明 `post` 清理步骤。

### 4.2 卡片 actions 配置（config_json）

```json
{
  "actions": [
    {"id":"act_...","label":"部署 v2.14.0","kind":"quick_run","quickRunId":"qr_...",
     "confirm":true,"confirmText":"确认部署到生产？","style":"primary","publicAllowed":false},
    {"id":"act_...","label":"打开客厅灯","kind":"browser_http","method":"POST",
     "url":"http://ha.local:8123/api/services/light/turn_on","visitorCredential":"Authorization: Bearer",
     "style":"default","publicAllowed":true}
  ]
}
```

校验：每卡 ≤8 个；`quick_run` 目标必须存在；danger 强制 confirm；`browser_http` 要求绝对 http(s) URL、请求头白名单、不得配置静态秘密值（带 `Authorization` 头必须走 `visitorCredential`）；`publicAllowed` 对 `quick_run` 仅在 `public_operate` 有意义，对 `browser_http` 在两种公开可操作档位均可。

### 4.3 flow 配置（config_json 存规范化结果）

用户提交 YAML（draft 格式，完整定义见 `docs/DASHBOARD-CONFIG-FORMAT.md`）：

```yaml
version: 1
flow:
  nodes:
    - id: build
      name: 构建
      run: 快捷执行/build-app
    - id: test
      name: 测试
      needs: [build]
      run: 快捷执行/run-tests
    - id: deploy
      name: 部署
      needs: [test]
      run: 快捷执行/deploy-prod
      confirm: true
  post:
    - name: 清理临时产物
      run: 快捷执行/cleanup
      when: always
```

服务端校验：DAG 无环、`needs` 引用存在、`run` 按名称解析到快捷执行项（落库为 ID）、节点数 ≤20、post 步骤 ≤4、`when` 枚举合法。解析后存规范化 JSON（含解析出的 ID），渲染与执行不重复解析 YAML。

### 4.4 Schema 迁移（schema 72 → 73）

- `custom_dashboards`：ALTER 加 `visibility`（回填 `is_public`）、`access_key_ciphertext`、`access_key_hint`。
- `custom_dashboard_cards`：重建表，`type` CHECK 枚举加 `'flow'`（第三次重建，照 `apply.go:327-376` 模式）；旧数据原样搬迁。
- 升级测试：最小兼容版本与 72 两个起点；`is_public` 映射、旧卡片 config_json 不受影响、CHECK 接受新类型。

## 5. 权限与审计

| 行为 | 权限 |
|---|---|
| 查看 `private` 面板 / 触发服务端动作 | `PermissionObserve` / `PermissionExecute` |
| 查看公开面板 | 匿名 slug |
| 公开页触发 `quick_run` | 面板访问 Key（仅 `public_operate`） |
| 公开页触发 `browser_http` | 无需 Key（`public_operate` / `anonymous_operate`，由访客浏览器执行） |
| 运行流程 | `PermissionExecute`（一期仅登录页） |
| 管理面板/卡片/Key | `PermissionManageOperations`（Key 变更 + 近期身份验证） |

审计：`trigger_dashboard_action`（含 Key 标识归属）、`run_dashboard_flow`（流程 ID、各节点结果）、`update_dashboard_visibility`、`rotate/revoke_dashboard_access_key`。`browser_http` 不经过服务端，无服务端审计（管理页明示）。匿名触发端点任一校验失败返回 404 防枚举。

## 6. 页面与交互

### 6.1 管理页

- 面板标题区的单一"公开开关"替换为四档可见性选择器；`public_operate` 展开访问 Key 区（标识、轮换、撤销、仅一次显示）。
- 卡片编辑抽屉分"数据绑定"与"事件响应"两段；flow 卡片的数据绑定段为流程配置（粘贴 YAML / 文件导入 / AI 说明链接）+ 解析出的节点预览图。
- 卡片在管理网格中显示 action 数量与 flow 节点数徽标。

### 6.2 监控页（登录）

- 卡片底部按钮区；`confirm` 先弹确认；执行状态行经 SSE 更新。
- flow 卡片渲染节点图：排队（灰）、执行中（蓝脉冲）、成功（绿）、失败（红）、跳过（暗）；连线表示 `needs`；"运行流程"按钮触发后逐节点推进，失败节点下方出现 post 步骤节点并执行。

### 6.3 公开页

- `public_read`：零按钮，与现状逐字节一致（契约测试断言）。
- `public_operate`：渲染标记公开的按钮；`quick_run` 需 Key（浏览器 localStorage 记住，随请求正文提交）；状态走 3–5 秒快照轮询。
- `anonymous_operate`：仅渲染 `browser_http` 按钮；点击后由浏览器直连目标；需要访客凭据时弹输入框（仅存 localStorage）。页面明示"该操作由你的浏览器直接发出，ScriptBoard 不经过服务端"。

### 6.4 端点

```text
POST /config/dashboard-cards/{id}/actions/{actionId}/trigger        # 登录，PermissionExecute
POST /config/dashboard-cards/{id}/flow/run                          # 登录，PermissionExecute
GET  /config/dashboard-cards/{id}/flow/events                       # SSE 节点状态
POST /public/dashboard/{slug}/cards/{id}/actions/{actionId}/trigger # public_operate + Key
```

全部返回 JSON，不 303。`anonymous_operate` 无任何新端点。

## 7. Node.js 脚本类型改动清单

| 点 | 位置 |
|---|---|
| 执行器链 | `internal/runmanager/manager.go:1482-1501` 两分支加 `.js` |
| 一次性执行白名单 | `manager.go:338` 加 `.js` |
| 语言列表 | `internal/quickrun/source.go:21` 两分支加 Node.js |
| 文件判定 / 高亮 | `internal/web/app.go:5052` / `:5061`（`.js → javascript`） |
| doctor | `internal/doctor/doctor.go:355` 加 `node` / `node.exe` |
| 测试 / 文档 | `source_test.go`、`app_test.go:843`；`docs/PRD.md` 8.2、README ×2 |

已知环境事项：`FuzzWindowsBatchArgumentRoundTrip` 在本开发机干净 HEAD 即失败（GBK 代码页），与本改动无关。

## 8. 实施顺序

1. **C 部分先行**（独立小改动），单独验收。
2. `CONTEXT.md`、`docs/DATA-MODEL.md` 术语；新增 ADR：四档可见性与匿名浏览器动作边界、flow 类型重建表、post 步骤语义、AI 配置不信任输入。
3. Schema 73 迁移与升级测试。
4. `customdashboard.Manager`：actions 校验、可见性生命周期、访问 Key、flow 配置解析与 DAG 校验。
5. 登录端点 + 管理页（可见性选择器、卡片编辑器两段式、flow 节点预览）。
6. 监控页：按钮区、执行状态行、flow 节点图渲染与 SSE 推进、post 步骤展示。
7. 公开页：`public_operate` Key 流程、`anonymous_operate` 浏览器动作与访客凭据。
8. 导入导出扩展 + `docs/DASHBOARD-CONFIG-FORMAT.md`。
9. 全部测试、本地重新部署验收、测试报告、README 与 ACCEPTANCE 更新。

## 9. 测试计划

### 9.1 领域与迁移

- actions：上限、目标存在、danger 强制确认、`browser_http` 拒绝静态秘密与非白名单头。
- flow：无环、悬空 needs、名称解析失败、节点/post 超限、非法 when；解析结果幂等。
- 迁移：`is_public` 映射、旧卡 config 不变、CHECK 接受 `flow`。
- Key：密封、轮换失效、锁定；访客凭据不出现在任何服务端存储与日志。

### 9.2 Web 与权限

- 权限矩阵：viewer 触发 403；operator 可触发；匿名端点 404 防枚举。
- `public_read` HTML 零按钮零端点痕迹；`anonymous_operate` HTML 无服务端触发端点、无 Key 流程。
- flow 运行：拓扑推进、失败短路、post 在成功/失败/always 三种条件下的触发与跳过。
- 导入：AI 生成的畸形配置被拒绝并给出逐条错误；合法配置完整落库（quickRunId 按名称重映射）。

### 9.3 浏览器契约与部署验收

- 监控页 flow 节点状态随 SSE 逐格推进；失败路径出现 post 节点。
- 公开可操作：Key 输入一次记住、轮换后失效；匿名可操作：按钮直连目标（用本地测试站验证浏览器侧请求）。
- 本地重新部署逐项验收（含 `.js` 快捷执行项、AI 生成配置导入），保留数据与实例，输出 `docs/test-reports/` 报告。

## 10. 验收标准

- 四档可见性按矩阵生效；`public_read` 行为与现状逐字节一致。
- `browser_http` 不经服务端、不存秘密；`quick_run` 公开触发必须有 Key；Key 不进 URL/HTML/日志/审计/导出。
- flow 卡片从 YAML 解析出节点图，执行时逐节点实时状态，post 步骤按 `when` 条件执行。
- 面板配置可导出、AI 按说明文档生成的配置可导入。
- `.js` 脚本以 Node.js 默认执行器跑通三条链路。
- 迁移、测试、部署验收全部完成。

## 11. 开发前需要再次确认的产品选择

- 匿名可操作仅限 `browser_http`（服务端零执行端点）——这是接受"匿名"二字的唯一前提。
- flow 一期不开放公开触发；节点仅 `quick_run` 类型。
- 流程编排优先复用 `internal/workflow`，复用不匹配时实现最小拓扑执行器，不扩展为通用编排平台。
- `docs/DASHBOARD-CONFIG-FORMAT.md` 随导入功能同批交付。
