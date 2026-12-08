# Linux 受管安装从 v2.16.4 升级到 v2.17.0

v2.16.4 的 Web 服务以 `scriptboard-web` 运行。默认安装的 `/opt/scriptboard/versions` 由 root 持有，网页准备更新时无法创建 `2.17.0.partial`。直接在原数据上运行新安装器也会触发外部凭据密钥的所有者检查。

以下步骤已在 Ubuntu 24.04 amd64、systemd 和默认目录的受管安装上验证。请在本机任务结束后安排停机。命令使用同一个 root Bash 会话，当前目录放置从本次 Release 下载的 Linux 安装器、`release-manifest.json` 和 `release-manifest.json.sig`。示例使用 amd64 安装器。如果数据或凭据位于自定义路径，需先核对并备份实际目录；下面的目录切换只适用于默认布局。

### 1. 验证安装包

```bash
set -eu
umask 022
app=/opt/scriptboard/current/scriptboard
data=/var/lib/scriptboard
cfg=/etc/scriptboard/config.yaml
pkg="$PWD/scriptboard-v2.17.0-linux-amd64.run"
"$app" version --json
"$app" update verify-package --archive "$pkg" \
  --manifest release-manifest.json --signature release-manifest.json.sig --json
```

确认当前版本为 v2.16.4，校验结果为 2.17.0，再继续。

### 2. 停止服务并备份

```bash
save=$(mktemp -d /root/scriptboard-upgrade-2170.XXXXXXXX)
saved_data="$data.before-2170"
fresh_data="$data.new-empty-2170"
test -d "$data/state"
test -d "$data/secrets"
test ! -e "$saved_data"
test ! -e "$fresh_data"
systemctl stop scriptboard.service scriptboard-runner.socket \
  scriptboard-runner.service scriptboard-broker.service
tar --acls --xattrs --numeric-owner -C / -cpf "$save/before.tar" \
  etc/scriptboard opt/scriptboard var/lib/scriptboard
tar -tf "$save/before.tar" >/dev/null
printf '离线备份目录 %s\n' "$save"
```

### 3. 装入新版服务，恢复原数据后再启动

```bash
"$app" service uninstall
mv -T "$data" "$saved_data"
chmod u+x "$pkg"
"$pkg" --extract-to "$save/release"
chmod u+x "$save/release/scriptboard"
"$save/release/scriptboard" service install --config "$cfg"
test "$(systemctl show scriptboard.service -p ActiveState --value)" = inactive
mv -T "$data" "$fresh_data"
mv -T "$saved_data" "$data"
"$app" service start
```

安装期间保留 `/opt/scriptboard/install.json`。原数据库与外部密钥在同一目录树中移回，可以继续使用原安装标识、账号与凭据。若命令中途失败，先确认原数据目录的位置，再恢复服务。保留离线备份及暂存目录，直至完成验收。

### 4. 验证原实例

```bash
"$app" version --json
systemctl is-active scriptboard.service scriptboard-broker.service
```

确认版本为 v2.17.0，两个服务均显示 `active`。使用原地址和原管理员账号登录，打开监控页并核对原有数据。
