# ScriptBoard

v2.18.1 provides 22 MCP host file tools with separate OAuth read and write scopes, and fixes startup for the managed Linux Broker. [Release notes (Chinese)](./docs/RELEASE_NOTES.md) · [Upgrade a managed Linux v2.16.4 installation (Chinese)](./docs/upgrade-linux-v2.17.0.md)

[简体中文](./README.md) | English

**Manage one Windows or Linux host—files, scripts, and runtime status—from a browser.**

ScriptBoard is built for personal servers, small-team utility hosts, and internal operations machines. It works with scripts already on the host, without requiring you to move them into a special repository or build an orchestration stack first.

[Download the latest release](https://github.com/backinfile/ScriptBoard/releases/latest) · [Release notes](./docs/RELEASE_NOTES.md) · [Install](#install) · [First steps](#first-steps) · [Troubleshooting](#troubleshooting)

> [!WARNING]
> ScriptBoard is not a sandbox for untrusted code. Run only trusted scripts, grant access only to trusted users, and do not expose the management interface directly to the public internet.

![ScriptBoard machine status](./docs/images/readme/overview-en.png)

## Remote workspace

The overview shows this machine and monitored SSH hosts. Edit hosts, identities, forwarding rules and sampling settings in a side drawer.

In **Remote → Hosts → SSH identities**, create an identity, see linked hosts, rename it or replace its credentials. Switch to **SSH hosts** to add a host. Open a terminal or files from the host row. **More actions** includes connection testing, editing and the host’s forwarding rules. Import OpenSSH configuration, save terminal splits and insert snippets. Copy files directly between two hosts in the SFTP panes and follow progress in the browser. The editor closes after the remote write completes. Compare your draft with the server copy if an edit conflicts. Open **Remote → SSH monitoring** to compare hosts. Select a host to set its sampling interval (5–3,600 seconds, default 15), mute alerts or inspect logs and processes. When adding or editing MySQL/MariaDB, Redis or PostgreSQL connections, select Direct or a saved SSH jump host. Enter the database address as seen from the selected host. All databases shows direct and tunneled connections. Select a host to filter the list and return to its open queries and drafts.

**Remote → Port forwarding** shows the actual listener. To bind a port on your device, run `scriptboard forward --url <rule URL> --listen 127.0.0.1:3307` and enter the ticket when prompted. Use `--ca` to trust a private CA for WSS. Server-side local and SOCKS rules listen on ScriptBoard. Reverse rules listen on the SSH host. To open forwarded sites in a browser, set `SCRIPTBOARD_FORWARD_BASE_URL` (for example `https://sites.example.net`) and route its wildcard subdomains to ScriptBoard. Local development can use `*.localhost`.

The Web interface and CLI accept HTTP/WS or HTTPS/WSS. Databases and forwarded sites support plaintext or TLS as configured. Skipping certificate verification exposes the connection to man-in-the-middle attacks. **Settings → System Maintenance → Application Updates** shows the last check result. Portable installations can check manually. Managed installations can also download in the background and restart on confirmation. Development builds do not check for releases.

## What it does

- **Manage files:** browse, search, preview, edit, batch-upload, and download host files; restore web-deleted files from Trash. Use **Go to** to enter a path or search the current directory, subdirectories, or all host locations and open the page containing the highlighted file.
- **Organize documents:** bookmark and group host documents; manage frequent directories on a dedicated Quick Access page.
- **Inspiration space:** share notes, links, tasks, timers, and freehand canvases together, with server-side saving for all signed-in users.
- **Run scripts:** execute PowerShell, Python, Shell, Batch, CMD, and Node.js scripts with live output, duration, and results.
- Under **Settings → Account → Browser notifications**, turn on Run results or website outage and recovery alerts. Keep a signed-in tab open over HTTPS or localhost. Click a notification to view details.
- **Reuse tasks:** save scripts as Quick Runs with parameters, variables, timeouts, and five-field Cron schedules. Define run parameters to fill in before each start; scripts read them as `SCRIPTBOARD_PARAM_<NAME>` environment variables or reference them as `{{PARAM_<NAME>}}` in the arguments template.
- **Observe the host:** inspect CPU, memory, storage, applications, Docker, Kubernetes, websites, and run history. The applications page refreshes only the enabled lists every five seconds and updates immediately when you return. Kubernetes external access, workloads, and nodes start collapsed, with manual refresh, auto refresh, and expand/collapse controls in one row. Filtering, searching, and sorting update only the workload section.
- Kubernetes workloads show full image references (tags or digests) and the latest associated container start time. Use Columns to save visible columns in this browser; wide tables scroll horizontally.
- **Build custom dashboards:** number, percentage, quota, key-value, website and registry cards; attach action buttons to trigger Quick Runs or send HTTP requests straight from the browser; share a dashboard as private, public read-only, access-key operated, or anonymous operated, and move cards between instances with export/import.
- **Manage data connections:** back up and restore MySQL/MariaDB; inspect Redis health, key types, TTLs, and memory without mutation. Registry uses the same connection sidebar as the database page; browse namespaces and image versions, and preview cleanup before deletion.
- **Manage image registries:** browse nested namespaces beside the image list, along with tags, compressed sizes, and version times. Click a namespace to filter its images; click the selected node again to expand or collapse its children. Connections switch between read-only and allow-changes modes; new connections default to read-only. Switch connections in the left-hand list and edit the current connection at the top right of the content area. Use Cleanup rules for bulk deletion or open an image for per-tag deletion.
- **Keep boundaries visible:** use fixed roles, audit records, host-security checks, bounded external triggers, and signed updates.
- **Filter host sign-ins:** choose SSH password/public key authentication or Windows RDP/network logins.

Custom sign-in dates require both a start and an end, spanning at most 31 days. Clear both dates to use the preset range.

<p align="center">
  <img src="./docs/images/readme/files-en.png" alt="ScriptBoard Host Files" width="49%">
  <img src="./docs/images/readme/quick-runs-en.png" alt="ScriptBoard Quick Runs" width="49%">
</p>

The interface is available in Simplified Chinese and US English and works on desktop and mobile browsers.

Registry connections support HTTP, HTTPS, and explicit certificate verification bypass (a man-in-the-middle risk). Deletion affects every tag sharing a digest; the registry must enable deletion and run garbage collection to reclaim storage. Rules use image creation time. Incomplete or oversized catalogs are rejected before cleanup.

## Supported environments

| System | Architectures | Release package |
| --- | --- | --- |
| Windows 10/11 and Windows Server 2019+ | amd64, arm64 | Single-file `*-setup.exe` |
| Linux with systemd | amd64, arm64 | Single-file `.run` |

Install the interpreters your scripts need, such as PowerShell, Python, or Bash. ScriptBoard does not provide a Docker deployment package.

## Install

A system-service installation is recommended. The installer extracts, verifies, registers, and starts the services. Defaults listen only on `127.0.0.1:8787`, so no configuration file is required first.

### Windows

Download the matching Setup from [GitHub Releases](https://github.com/backinfile/ScriptBoard/releases/latest), then run it from an elevated PowerShell window:

```powershell
.\scriptboard-vX.Y.Z-windows-amd64-setup.exe
```

Program files go to `C:\Program Files\ScriptBoard`; state is stored under `C:\ProgramData\ScriptBoard\state`.

### Linux

Download the matching `.run` file, then execute:

```bash
chmod +x ./scriptboard-vX.Y.Z-linux-amd64.run
sudo ./scriptboard-vX.Y.Z-linux-amd64.run
```

Program files go to `/opt/scriptboard`; state is stored under `/var/lib/scriptboard/state`.

A successful installation reports the version and `STATE: RUNNING`. To verify it later, run:

```text
scriptboard service status
scriptboard service verify
```

### Portable trial

Portable mode is useful for trying files, scripts, and monitoring. It runs only the Web process as the current user, so privileged host-security and firewall operations are unavailable.

```powershell
.\scriptboard-vX.Y.Z-windows-amd64-setup.exe --extract-to C:\ScriptBoard-Portable
Set-Location C:\ScriptBoard-Portable
New-Item -ItemType Directory -Force .\state
.\scriptboard.exe serve --state-root "$PWD\state"
```

```bash
chmod +x ./scriptboard-vX.Y.Z-linux-amd64.run
./scriptboard-vX.Y.Z-linux-amd64.run --extract-to "$PWD/scriptboard-portable"
cd ./scriptboard-portable
mkdir -p state
./scriptboard serve --state-root "$PWD/state"
```

## First steps

1. Open <http://127.0.0.1:8787>. New installations show administrator setup.
2. Use the startup setup link, or paste the token from `state_root/secrets/initialization-token`.
3. Choose a username and password, then save to enter the application. Tokens last 24 hours; restart an unfinished installation to generate a new token.
4. Open Resources → Host Files, select an existing script, or upload files and create a Quick Run.

Existing accounts sign in normally. Use **Sign out** at the bottom of the sidebar to end your session. Automated deployments can provide `--admin-password-file` to skip setup; the supplied credentials are written to the account database once during startup. Subsequent account edits take effect immediately. Local account recovery remains available with `scriptboard admin reset`.

Upload results show whether each file was created, overwritten, or renamed. For multi-file uploads, ScriptBoard validates the whole batch before committing it, so a failed batch does not leave partial results. Files and directories can both be pinned to instance-wide Quick access. A pinned file opens its containing directory and focuses the file; display names and ordering can be edited in place.

## Everyday use

### Quick Runs and schedules

A Quick Run stores a script path, arguments, timeout, and script digest. If the script changes, the old configuration refuses to start until an authorized user republishes it. Reorder switches every group into draggable mode on the current page. Schedules use standard five-field Cron; for example, `0 2 * * *` runs every day at 02:00. Missed schedules are not replayed after downtime.

Each External Interface function can independently require approval; the default is off. Variable, log, upload, and Quick Run calls that require approval first appear on the Approvals tab. Every approval has a type-specific detail drawer showing variable before/after values, pending log content, Quick Run configuration, or the cached upload content together with its target directory and name-conflict outcome. Reviewers can download a pending cached upload without claiming it or writing it to the target directory. Upload content reaches the target filesystem only after approval. Rejection, configuration drift, and failed recovery do not execute the target action, and each approval can be claimed only once.

### Monitoring and connections

ScriptBoard can show local resources, applications, Docker containers, multiple Kubernetes clusters, websites, and monitored SSH hosts. Kubernetes monitoring includes declared NodePort, LoadBalancer, external IP, ExternalName, and Ingress entry points. Kubernetes connections start in observe-only mode; limited operations must be enabled explicitly.

MySQL, Redis, Kubernetes, website, and model endpoints preserve the secure and plaintext modes supported by their protocols. Plaintext exposes credentials and data. Explicitly skipping certificate verification risks man-in-the-middle attacks; the UI preserves and warns about that choice.

### Roles

| Role | Intended use |
| --- | --- |
| Administrator | All features, users, and system settings |
| Maintainer | Files, runs, schedules, monitoring, and connections |
| Operator | Read regular files and start scripts |
| Viewer | Read-only monitoring and history |

Roles apply to the whole instance. Custom roles and per-script permissions are not currently supported.

MySQL connections open local backups first. Backups, downloads, plans, and execution history remain accessible while the server is offline. Backup downloads use the browser's native download flow. Hover over a database connection to see its full name and address. Click a backup plan name to inspect its Cron expression, next five occurrences, and paginated execution history.
The business database list refreshes whenever you open the backup plan editor.
Click an operation record to view its status, progress, and any failure details.

Redis keyspace supports colon (`:`) or double-colon (`::`) grouping, defaulting to double colon. Pagination and value previews preserve the selected mode.

When editing a Redis connection, leaving the password blank preserves it. To change the host, port, or TLS settings of a passwordless instance, explicitly select “Use an empty password”.

## Network and configuration

The defaults are suitable for local access. Create a YAML file only when you need to change the listen address, TLS, state directory, or reverse-proxy settings.

```yaml
state_root: C:\ProgramData\ScriptBoard\state
listen: 127.0.0.1:8787
allowed_hosts:
  - 127.0.0.1
  - localhost
update_check: true
```

On Linux, `state_root` is normally `/var/lib/scriptboard/state`. Validate changes before restarting:

```text
scriptboard config validate --config CONFIG_PATH
scriptboard doctor --config CONFIG_PATH
scriptboard audit verify --config CONFIG_PATH
```

For remote access, prefer a trusted VPN, zero-trust network, or HTTPS reverse proxy. A non-loopback listener requires an explicit Host allowlist; forwarded headers from untrusted proxies are ignored.

## MCP agent access

Under **Settings → Integrations and notifications → MCP clients and access**, copy the command for Codex CLI or Claude Code. Operators and viewers can copy the same commands under **Settings → Account → Agent connections**. Other remote OAuth-capable MCP clients can use the server URL. Follow the client's sign-in prompt to authorize access in the browser.

**Local stdio.** Install Node.js 22 or 24 and npm on the client machine. Copy **Local MCP (stdio configuration)** into a client that accepts `mcpServers`. The client runs a pinned version of `mcp-remote` through `npx`, downloading it on first use. The bridge serves tools over stdin/stdout and connects to the configured ScriptBoard instance with browser OAuth. A local deployment defaults to `http://127.0.0.1:8787/mcp`.

For a private CA, set `NODE_EXTRA_CA_CERTS` to its certificate file in the bridge's `env`. For the explicit **Skip certificate verification** configuration, first run `npm install -g mcp-remote@0.17.2`. This option prevents the bridge from verifying the server's identity and exposes the connection to man-in-the-middle attacks.

Codex can also register a local stdio command.

```sh
codex mcp add scriptboard -- npx -y mcp-remote@0.17.2 http://127.0.0.1:8787/mcp --transport http-only --allow-http
```

**Remote Streamable HTTP.** Connect directly to the server URL. The examples use the default local instance. For a remote deployment, use its reachable URL.

```sh
# Codex CLI
codex mcp add scriptboard --url http://127.0.0.1:8787/mcp

# Claude Code
claude mcp add --transport http scriptboard http://127.0.0.1:8787/mcp
```

Observe access covers host status, Quick Runs, run history, schedules and website health. Filter runs by status or source, then use a returned `run_id` for details and logs. With `scriptboard.execute`, operators and higher roles can start published Quick Runs and stop runs subject to their role and ownership.

Operators and higher roles can authorize `scriptboard.host_files.read` to browse, search, and download host files and view logs and permissions. Maintainers and administrators can authorize `scriptboard.host_files.write` to upload, edit, move files, change permissions, and manage trash. Write access includes read access. Moving files, changing permissions, and emptying trash require authorization within the last 10 minutes.

Disable the complete MCP/OAuth route set in YAML with:

```yaml
mcp_enabled: false
```

MCP inherits `listen`, TLS, `allowed_hosts`, `trusted_proxies`, and `canonical_external_url`. If the main listener is deliberately moved off loopback, MCP becomes reachable under the same policy. Plain HTTP on a non-loopback listener exposes login and operation traffic; prefer TLS, a trusted HTTPS reverse proxy, or a controlled private network.

## Updates and backups

Administrators can download and install signed releases under **System Settings → Maintenance → Application updates**, including on Windows service installations. Every package is checked against its signature, platform, size, and SHA-256. ScriptBoard will not switch versions while a script is running.

Back up these items regularly:

- host files that must be retained;
- `state_root`;
- a custom `config.yaml`;
- the external credential master key and audit-signing material paired with the State Root.

The CLI can create an authenticated encrypted Private State Backup. Stop all ScriptBoard services before restoring. See the [project documentation](./docs/) for complete commands and cross-host recovery requirements. Back up before upgrading; database migrations are forward-only.

## Troubleshooting

Start with the read-only diagnostic:

```text
scriptboard doctor --config CONFIG_PATH
```

| Problem | Check first |
| --- | --- |
| The page does not open | Service state, listen address, port, and TLS/reverse proxy |
| A script does not run | Required interpreter and service-identity access to the script and working directory |
| A file operation is rejected | Protected or busy path, or insufficient disk space |
| A schedule did not catch up | Missed schedules are not replayed after downtime |

Stop the service before resetting the Administrator password, then run:

```text
scriptboard admin reset --config CONFIG_PATH
```

The new one-time password is written to `state_root/secrets/initial-admin-password`.

## More information

- [Release notes](./docs/RELEASE_NOTES.md)
- [Security reporting](./SECURITY.md)
- [Project documentation](./docs/)
- `scriptboard help` for all local commands

## Inspiration space

Open **Resources → Inspiration space**, select **New space**, and enter a name. Changes save automatically; retry if saving a new space fails. Click a tab once to switch spaces; use **Space actions** on the right to rename or delete. Undo deletion from the bottom toolbar. The floating toolbar switches between View and Edit. Add notes, links, tasks, timers, and canvases, rename blocks, and reorder them. Canvases offer 10 colors, a local eraser, and editable multiline text with font size, color, dragging, deletion, and undo. View mode keeps links, task completion, timers, and canvas panning available.

Use the pen, line, arrow, rectangle, or ellipse tools to drag out strokes and shapes, with undo support. Canvas presets (S / M / L / XL) resize the viewport without scaling existing strokes. Choose **Move canvas** and drag, use arrow keys, or temporarily pan with the middle mouse button. **Reset view** returns to the origin. XL fits the available workspace; the board tabs stay fixed while content scrolls.

SSE notifies clients after saves, and reconnecting fetches the latest state. View mode updates automatically; Edit mode refreshes untouched blocks while preserving active input. All signed-in users can view and edit the same server-saved space. Anonymous access is blocked. Different blocks save independently. Same-block conflicts preserve local content and offer the shared version or an explicit local save. Structural conflicts preserve a downloadable local backup. Default new-space limits: 32 boards, 300 total blocks, 100 blocks per board, 200 tasks or links per block, 60,000 drawing points, and a 4 MiB workspace document. Upgrades combine existing personal boards and retain enough capacity to edit all migrated data. Without JavaScript, basic forms remain available for notes, links and tasks; drawing, panning and live timers require JavaScript.

### Embed another ScriptBoard

On the embedded instance, set `frame_ancestors: ["https://parent.example"]` in `config.yaml` and restart. Alternatively, use comma-separated `SCRIPTBOARD_FRAME_ANCESTORS` or repeat `--frame-ancestor`. Only list trusted parent origins (scheme, host, optional port; no path). Embedding is disabled by default.

On the parent, add the target URL as a custom tab, select the target login-state mode, and enable it. Sign in with the target instance account. Use distinct hostnames for the two instances to avoid cookie collisions. Same-site HTTP works; cross-site login requires target HTTPS and third-party cookies allowed by the browser. HTTPS parents cannot embed HTTP targets. Use “Open in new window” if blocked. Language selection is retained in the embedded interface. Accounts and Key login are not shared between instances.

## Script memory limits

Use **Settings → Instance → Memory limits** to edit limits in a drawer. Administrators and maintainers can save limits to the instance state database. The default task limit applies to new tasks immediately after saving; active tasks retain their limits. Runner total and platform limits require a restart.

Leave **Task memory limit** blank in tasks or Quick Runs to inherit the latest default, or enter `512MiB`, `8GiB`, or `unlimited`. Limits include child processes. Run details retain the task limit used for that execution.

Managed installations keep Web and Broker running. Local jobs wake the Runner. It exits after the last job finishes and five minutes pass without another request. Set `runner_idle_timeout: 5m` in YAML to change the interval, or use `0s` to keep the Runner running after its first job.

Windows defaults: 4 GiB total, 4 GiB per Run, 2 GiB per process. Edit the process limit in the Memory limits drawer. Linux defaults: 2 GiB across the Runner service, no additional per-Run limit. Linux swap defaults to `0`; it also accepts a capacity or `unlimited`. Managed Linux execution requires cgroup v2. Task memory settings do not change the swap policy.

Apply global changes with elevated `scriptboard service restart`, or restart the Windows portable process. Linux global quotas are enforced by the managed service; portable task limits require a systemd service with delegated memory control. On Linux, use this command to synchronize service limits; a direct `systemctl restart` does not rewrite them. The Runner startup log reports the applied configuration.

`unlimited` removes only that layer's limit. Tasks remain subject to the total limit and Windows process limit. Removing every limit can exhaust host memory; operating-system and parent-service limits still apply.

## Git projects

Open **Resources → Git projects** to add a remote repository or register an existing checkout. Choose the checkout directory, open it in Host Files, batch clone or update projects, switch branches, discard changes, or force an update. The host requires Git. Existing checkouts need a supported `origin` URL and access for the service account. HTTPS, HTTP, SSH, and the Git protocol are supported. Skipping HTTPS certificate verification can expose the connection to man-in-the-middle attacks.

Quick Runs use the current local script by default. Select Git projects in a Quick Run or its group to update them before running. Group projects update first. A failed update skips the script.

Editable records support private notes of up to 500 characters. Registry connections default to read-only, with connection tests, image details and bulk-operation previews.

Registry dashboard scans show progress and resume after a restart. New and leading versions are checked first; other displayed tags rotate over five rounds. Enable **Check all displayed versions every round** for a full check. Manual and scheduled refreshes share a per-registry request budget. Search the ScriptBoard log for `Registry scan completed` to see requests by type, HTTP time, and time spent waiting for the rate limit.

Public action buttons report run outcomes. See the [dashboard configuration format](docs/DASHBOARD-CONFIG-FORMAT.md).

Data cards support HTTP and HTTPS. To reach an internal API, enable **Allow private network access and custom ports** in the card settings. HTTPS verifies certificates by default. Skipping verification exposes the connection to man-in-the-middle attacks.

Image versions are ordered newest first by creation time, with unknown dates last. Dashboards support localized controls, mobile editing; expand the selected image scope before cleanup.

Dashboard registry cards group images by path prefix. Expand or collapse each level; this browser remembers the state separately for each card.

Source builds require Go 1.26.11 or later. See the [release guide (Chinese)](docs/RELEASING.md).
