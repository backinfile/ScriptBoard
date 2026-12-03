<!-- 维护提示：本文件存在两份副本（docs/DASHBOARD-CONFIG-FORMAT.md 与 internal/web/ui/assets/dashboard-config-format.md，后者随二进制内嵌供面板页下载），修改时请同步两处（有测试守护）。 -->
# 自定义面板配置导入导出格式

本文档描述自定义面板「节点配置」JSON 文件的完整格式，供人工编写与 AI 生成使用。文件由面板设置页导出、导入，用于在实例之间迁移卡片（含操作按钮）。

- 导出：面板设置页勾选卡片后导出，文件名形如 `scriptboard-dashboard-nodes-20060102-150405.json`。
- 导入：面板设置页「导入节点」上传该文件，可勾选文件中的部分卡片导入。
- 限制：文件 ≤ 2 MB；卡片数量 1–100；顶层与卡片记录层拒绝未知字段；`config` 内部字段按类型校验（操作按钮拒绝未定义字段）。
- 导出时敏感值（如请求头中的凭据）会被脱敏，迁移后需重新配置。

## 顶层结构

```json
{
  "format": "scriptboard.custom-dashboard-nodes",
  "version": 1,
  "exported_at": "2026-09-15T06:00:00Z",
  "nodes": []
}
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `format` | string | 固定为 `scriptboard.custom-dashboard-nodes`，不匹配拒绝导入 |
| `version` | number | 固定为 `1` |
| `exported_at` | string | RFC 3339 时间戳，仅记录 |
| `nodes` | array | 卡片列表，1–100 条 |

## 卡片字段（nodes[]）

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `name` | string | 是 | 卡片名称，1–80 字符 |
| `type` | string | 是 | `number`、`percentage`、`quota`、`key_value`、`website`、`registry` |
| `source_url` | string | 按类型 | 数据源地址（website / registry 类型不用） |
| `headers` | object | 否 | 请求头键值对，随 `source_url` 请求发送 |
| `value_path` | string | 按类型 | 主值取值路径 |
| `secondary_path` | string | 按类型 | 次值取值路径（quota 类型必填） |
| `formula` | string | 否 | 展示公式 |
| `config` | object | 否 | 类型私有配置，见下文 actions |
| `refresh_seconds` | number | 否 | 刷新间隔秒数；≤0 取 60，下限 15，上限 86400 |
| `website_monitors` | string[] | website | 网站监控名称列表，导入时按名称重映射为本机监控 ID |

## 数据源连接选项

数值、百分比、配额和键值卡片支持以下 `config` 字段，默认值均为 `false`。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `allowPrivate` | bool | 允许本卡片通过 HTTP 或 HTTPS 访问私网和自定义端口 |
| `skipTLSVerify` | bool | 跳过 HTTPS 证书验证，有中间人攻击风险 |

## 操作按钮（config.actions）

任何类型的卡片都可以在 `config.actions` 中携带操作按钮，每张卡片最多 8 个。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 操作 ID；留空由服务端生成 `act_` 前缀 ID |
| `label` | string | 按钮名称，1–40 字符 |
| `kind` | string | `quick_run`（触发快捷执行项）或 `browser_http`（浏览器直发 HTTP 请求） |
| `quickRunId` | string | `quick_run` 必填；本机快捷执行项 ID |
| `quickRunName` | string | 仅导出文件携带；导入时按名称重映射为 `quickRunId` 后删除，不落库 |
| `confirm` | bool | 触发前是否二次确认；`danger` 样式强制为 true |
| `confirmText` | string | 确认文案，开启确认时必填，1–200 字符 |
| `style` | string | `default`、`primary`、`danger` |
| `publicAllowed` | bool | 是否允许在公开面板（公开可操作档）中触发 |
| `method` | string | `browser_http` 必填，`GET` 或 `POST` |
| `url` | string | `browser_http` 必填；绝对 HTTP/HTTPS 地址，不允许用户信息片段与 `#` 锚点 |
| `visitorCredential` | string | `browser_http` 可选；声明访客浏览器提供的请求头名（≤100 字符、无控制字符）。禁止配置任何静态凭据值 |

导入重映射规则：本机 `quickRunId` 仍然有效则保留；否则按 `quickRunName` 匹配本机同名快捷执行项；仍未匹配的 `quick_run` 操作被丢弃（其余操作保留）。`browser_http` 不依赖快捷执行项，不受影响。

## 端到端示例

纯数据面板（一个数值卡片）：

```json
{
  "format": "scriptboard.custom-dashboard-nodes",
  "version": 1,
  "exported_at": "2026-09-15T06:00:00Z",
  "nodes": [
    {
      "name": "在线人数",
      "type": "number",
      "source_url": "https://api.example.com/stats",
      "value_path": "online",
      "refresh_seconds": 60
    }
  ]
}
```

带操作按钮的卡片（一个快捷执行操作 + 一个浏览器直发操作）：

```json
{
  "format": "scriptboard.custom-dashboard-nodes",
  "version": 1,
  "exported_at": "2026-09-15T06:00:00Z",
  "nodes": [
    {
      "name": "发布状态",
      "type": "key_value",
      "source_url": "https://api.example.com/release",
      "refresh_seconds": 300,
      "config": {
        "actions": [
          {
            "id": "act_deploy",
            "label": "重新部署",
            "kind": "quick_run",
            "quickRunId": "",
            "quickRunName": "部署生产环境",
            "confirm": true,
            "confirmText": "确认触发生产部署？",
            "style": "danger",
            "publicAllowed": false
          },
          {
            "id": "act_approve",
            "label": "审批通过",
            "kind": "browser_http",
            "method": "POST",
            "url": "https://ci.example.com/approve",
            "visitorCredential": "Authorization",
            "confirm": false,
            "style": "primary",
            "publicAllowed": true
          }
        ]
      }
    }
  ]
}
```

## 常见导入错误

| 界面错误码 | 含义 | 排查 |
| --- | --- | --- |
| `file_required` | 未选择文件 | 选择由 ScriptBoard 导出的 JSON 文件 |
| `too_large` | 文件超过 2 MB | 拆分卡片分批导出导入 |
| `invalid` | 文件无法识别 | 检查 `format`/`version`、未知字段、卡片数量（1–100）、名称长度（≤80）、`config` 是否为合法 JSON |
| `selection_required` | 未勾选任何卡片 | 在导入确认页至少勾选一项 |
| `failed` | 卡片配置无效 | 检查快捷执行项绑定、HTTP/HTTPS 地址及危险操作的确认设置。 |
