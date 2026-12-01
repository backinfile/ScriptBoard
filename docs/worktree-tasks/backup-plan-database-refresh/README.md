# 修复 MySQL 备份计划和操作历史

## 原始输入

```text
修改备份计划的时候业务数据库没有刷新，还是用的旧的数据库列表
```

```text
$worktree-task
```

```text
操作未完成\
{"ID":"<操作 ID>","Kind":"backup","InstanceID":"<实例 ID>","Database":"<业务数据库>","TargetDatabase":"","BackupID":"<备份 ID>","SafetyBackupID":"","PlanID":"","Phase":"completed","Error":"","RollbackError":"","BytesTotal":967878,"BytesCompleted":967878,"CancelRequested":false,"CreatedAt":"2026-12-01T01:16:51.274102714Z","UpdatedAt":"2026-12-01T01:16:52.239699486Z","Actor":{"UserID":"<用户 ID>","Username":"<用户名>"}}\
HTTP: —\
请求: GET /resources/databases/operations/<操作 ID>/status 你分析下点击操作历史弹出的这个错误是啥
```

```text
全部修复
```

```text
合并 清理分支
```

## 计划

1. 复现编辑 MySQL 备份计划时显示旧数据库列表的问题。
2. 修复选项加载并验证原有计划的编辑行为。
3. 修复操作历史将 JSON 状态响应当作页面打开的问题。
4. 提交修复，确认后合回 `dev`。

## 结果

- 打开编辑抽屉时查询当前 MySQL 实例的业务数据库，保留计划已勾选的数据库。实例不可用时显示查询错误，仍可编辑计划的本地配置。
- 操作历史原先将成功的 JSON 响应交给 HTML 页面导航。现在点击记录会打开所选实例的操作详情，展示状态、处理进度和实际失败原因。
- HTTP 回归测试复现了原问题，修复后验证了数据库列表更新、新数据库可保存、原有勾选保留，以及普通计划列表继续从本地读取。
- HTTP 测试验证了已完成和失败记录的详情、实例归属校验和 JSON 状态接口。
- 在 Edge 中验证了计划编辑和保存、删除确认，以及已完成和失败记录的详情打开、关闭和焦点返回。
