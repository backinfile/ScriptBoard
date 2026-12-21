# ScriptBoard v2.19.0

## 浏览器通知

在 **设置 → 账户 → 浏览器通知** 中，可以分别开启两类提醒。两项默认关闭，按账户和浏览器保存。

- **Run 完成** 支持成功、失败、取消和超时。点击通知打开对应的 Run 详情。
- **网站故障与恢复** 在确认故障或恢复时提醒。点击通知打开对应的网站监控详情。

通过 HTTPS 或本机地址访问并允许浏览器通知，保持任一已登录的 ScriptBoard 页面打开即可接收提醒。

## 安全更新

本版使用 [Go 1.26.12](https://go.dev/doc/devel/release#go1.26.12) 构建，包含 HTTP 和文件上传处理的安全修复。

## 升级

从 Linux v2.16.4 默认受管安装升级时，请先完成[保留数据的手动升级步骤](https://github.com/backinfile/ScriptBoard/blob/v2.19.0/docs/upgrade-linux-v2.17.0.md)。
