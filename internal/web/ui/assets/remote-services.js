export function connections(ui, generation) {
  const { el, t, button, dialog, api, state, content, refresh, request } = ui;
  const { actionButton, link, menu, empty } = ui;
  const filters = (state.ruleFilters ||= {
    host: new URLSearchParams(location.search).get("host") || "",
    status: "",
  });
  const hosts = state.catalog.Hosts;
  if (filters.host && !hosts.some((h) => h.ID === filters.host))
    filters.host = "";
  const states = {
    running: t("运行中", "Running"),
    stopped: t("已停止", "Stopped"),
    failed: t("失败", "Failed"),
  };
  const modes = {
    local: t("服务端本地转发", "Server-side local"),
    reverse: t("反向转发", "Reverse"),
    socks: t("动态 SOCKS", "Dynamic SOCKS"),
    client: t("设备本地端口（CLI）", "Device port (CLI)"),
    web: t("浏览器站点", "Browser site"),
  };
  async function edit(rule = {}) {
    const form = await dialog(
      t("转发规则", "Forwarding rule"),
      [
        ["Name", t("名称", "Name"), "text", { required: true }],
        [
          "HostID",
          t("SSH 主机", "SSH host"),
          hosts
            .filter((h) => !h.Disabled || h.ID === rule.HostID)
            .map((h) => [h.ID, h.Name]),
        ],
        ["Kind", t("类型", "Type"), Object.entries(modes)],
        ["Listen", t("监听地址", "Listen address")],
        ["Target", t("目标地址", "Target address")],
        [
          "Scheme",
          t("站点协议", "Site protocol"),
          [
            ["http", "HTTP"],
            ["https", "HTTPS"],
          ],
        ],
        [
          "CAPEM",
          t("站点 CA 证书（PEM）", "Site CA certificate (PEM)"),
          "area",
        ],
        [
          "SkipVerify",
          t(
            "跳过站点证书校验（有中间人攻击风险）",
            "Skip site certificate verification (man-in-the-middle risk)",
          ),
          "checkbox",
        ],
        ["Auto", t("自动重连", "Auto-reconnect"), "checkbox"],
      ],
      {
        HostID:
          (
            hosts.find((h) => h.ID === filters.host && !h.Disabled) ||
            hosts.find((h) => !h.Disabled)
          )?.ID || "",
        Kind: "local",
        Listen: "127.0.0.1:0",
        Target: "127.0.0.1:80",
        Scheme: "http",
        ...rule,
      },
      rule.State === "running" || (rule.State === "failed" && rule.Auto)
        ? t("保存并停止", "Save and stop")
        : t("保存", "Save"),
      {
        configure(form) {
          const fields = form.elements,
            kind = fields.Kind.value;
          const bound = ["local", "reverse", "socks"].includes(kind);
          const secure = kind === "web" && fields.Scheme.value === "https";
          for (const [field, visible] of [
            [fields.Listen, bound],
            [fields.Target, kind !== "socks"],
            [fields.Scheme, kind === "web"],
            [fields.CAPEM, secure],
            [fields.SkipVerify, secure],
          ]) {
            field.closest("label").hidden = !visible;
          }
          fields.Listen.closest("label").firstElementChild.textContent =
            kind === "reverse"
              ? t("SSH 主机监听地址", "SSH host listener")
              : t("ScriptBoard 监听地址", "ScriptBoard listener");
          fields.Target.closest("label").firstElementChild.textContent =
            kind === "reverse"
              ? t(
                  "从 ScriptBoard 访问的目标",
                  "Target reached from ScriptBoard",
                )
              : t("从 SSH 主机访问的目标", "Target reached from SSH host");
          fields.HostID.required = true;
          fields.Listen.required = bound;
          fields.Target.required = kind !== "socks";
        },
        submit: (draft) =>
          api("rule.save", { Rule: { ...draft, ID: rule.ID || "" } }),
      },
    );
    if (form) await refresh();
  }
  const toolbar = el("div", undefined, "rw-rule-filters"),
    list = el("div", undefined, "rw-rule-list");
  const rules = state.catalog.Rules;
  const global = ui.root.querySelector("[data-global]");
  global.append(
    hosts.some((h) => !h.Disabled)
      ? actionButton(
          t("新建规则", "New rule"),
          () => edit(),
          "plus",
          "button button--primary",
        )
      : link(
          t("添加主机", "Add host"),
          "/remote/hosts?new=1",
          "plus",
          "button button--primary",
        ),
  );
  const running = rules.filter((r) => r.State === "running").length;
  ui.root.querySelector("[data-rw-count]").textContent = t(
    `${rules.length} 条规则 · ${running} 条运行中`,
    `${rules.length} ${rules.length === 1 ? "rule" : "rules"} · ${running} running`,
  );
  const hostFilter = ui.select(
    [["", t("全部主机", "All hosts")], ...hosts.map((h) => [h.ID, h.Name])],
    filters.host,
    (v) => {
      filters.host = v;
      draw();
    },
  );
  hostFilter.setAttribute("aria-label", t("筛选主机", "Filter by host"));
  const statusFilter = ui.select(
    [["", t("全部状态", "All statuses")], ...Object.entries(states)],
    filters.status,
    (v) => {
      filters.status = v;
      draw();
    },
  );
  statusFilter.setAttribute("aria-label", t("筛选状态", "Filter by status"));
  toolbar.append(hostFilter, statusFilter);
  content.append(toolbar, list);
  function ruleRow(r) {
    const row = el("tr");
    const identity = el("td"),
      endpoint = el("td"),
      status = el("td"),
      ops = el("td");
    const bar = el("div", undefined, "rw-row-actions");
    identity.append(el("strong", r.Name), el("small", modes[r.Kind], "rw-dim"));
    const host = hosts.find((h) => h.ID === r.HostID);
    const source =
      r.Kind === "web"
        ? t("浏览器站点", "Browser site")
        : r.Kind === "client"
          ? t("设备端 CLI", "Device CLI")
          : r.Bound || r.Listen;
    endpoint.append(el("code", source));
    if (r.Kind !== "socks")
      endpoint.append(el("small", "→ " + r.Target, "rw-dim"));
    status.append(
      el(
        "span",
        states[r.State] || r.State || "—",
        "pill" +
          (r.State === "running"
            ? " ok"
            : r.State === "failed"
              ? " danger"
              : ""),
      ),
    );
    if (r.Failure) status.append(el("small", r.Failure, "rw-rule-error"));
    const toggle = actionButton(
      r.State === "running"
        ? t("停止", "Stop")
        : r.State === "failed"
          ? t("重试", "Retry")
          : t("启动", "Start"),
      async () => {
        toggle.disabled = true;
        try {
          await api(r.State === "running" ? "rule.stop" : "rule.start", {
            ID: r.ID,
          });
        } finally {
          try {
            await refresh();
          } finally {
            toggle.disabled = false;
          }
        }
      },
      r.State === "running" ? "pause" : "play",
      "button button--quiet",
    );
    const more = menu(r.Name + " · " + t("更多操作", "More actions"), [
      button(t("编辑", "Edit"), () => edit(r)),
      button(t("删除", "Delete"), async () => {
        if (
          await dialog(
            t("删除", "Delete") + " · " + r.Name,
            [],
            {},
            t("删除", "Delete"),
          )
        ) {
          await api("rule.delete", { ID: r.ID });
          await refresh();
        }
      }),
    ]);
    if (host?.Disabled && r.State !== "running") {
      toggle.disabled = true;
      toggle.title = t("主机已停用", "Host disabled");
    }
    bar.append(toggle);
    if (r.Auto && r.State === "failed")
      bar.append(
        button(t("停止重连", "Stop reconnecting"), async () => {
          await api("rule.stop", { ID: r.ID });
          await refresh();
        }),
      );
    ops.append(bar);
    row.append(identity, el("td", host?.Name || "—"), endpoint, status, ops);
    if (r.State === "running" && ["web", "client"].includes(r.Kind))
      bar.append(
        button(
          r.Kind === "web"
            ? t("打开站点", "Open site")
            : t("连接 CLI", "Connect CLI"),
          async () => {
            const win =
              r.Kind === "web" ? window.open("about:blank", "_blank") : null;
            if (win) win.opener = null;
            try {
              const data = await request("/remote/access", { ID: r.ID });
              if (r.Kind === "web") {
                if (win) win.location.replace(data.url);
                else location.assign(data.url);
              } else {
                await dialog(
                  t("设备本地端口", "Device-side port"),
                  [
                    ["uri", "URL"],
                    ["ticket", t("连接票据", "Ticket")],
                  ],
                  { uri: data.url, ticket: data.ticket },
                  t("关闭", "Close"),
                );
              }
            } catch (e) {
              win?.close();
              throw e;
            }
          },
        ),
      );
    bar.append(more);
    return row;
  }
  function draw() {
    const visible = rules.filter(
      (r) =>
        (!filters.host || r.HostID === filters.host) &&
        (!filters.status || r.State === filters.status),
    );
    list.replaceChildren();
    if (!visible.length) {
      list.append(
        empty(
          rules.length
            ? t("没有匹配的规则", "No matching rules")
            : t("暂无转发规则", "No forwarding rules"),
          "network",
        ),
      );
    } else {
      const table = el("table", undefined, "rw-rules-table"),
        head = table.createTHead().insertRow();
      const labels = [
        t("规则", "Rule"),
        t("主机", "Host"),
        t("监听 → 目标", "Listener → target"),
        t("状态", "Status"),
        t("操作", "Actions"),
      ];
      for (const label of labels) {
        const th = el("th", label);
        th.scope = "col";
        head.append(th);
      }
      const body = table.createTBody();
      for (const r of visible) {
        const row = ruleRow(r);
        Array.from(row.cells).forEach(
          (cell, i) => (cell.dataset.label = labels[i]),
        );
        body.append(row);
      }
      list.append(table);
    }
    window.ScriptBoardRenderIcons?.(ui.root);
  }
  draw();
  let timer,
    closed = false;
  const pollStatus = el("small");
  content.append(pollStatus);
  async function poll() {
    if (closed) return;
    try {
      if (!document.hidden) {
        const catalog = await api("catalog");
        pollStatus.textContent = "";
        if (
          !closed &&
          state.generation === generation &&
          JSON.stringify(catalog.Rules) !== JSON.stringify(state.catalog.Rules)
        ) {
          state.catalog = catalog;
          ui.render();
        }
      }
    } catch (e) {
      if (!closed && e.name !== "AbortError")
        pollStatus.textContent = e.message;
    } finally {
      if (!closed) timer = setTimeout(poll, 5000);
    }
  }
  timer = setTimeout(poll, 5000);
  return () => {
    closed = true;
    clearTimeout(timer);
  };
}
function chart(el, series, labels, times) {
  const c = el("canvas", undefined, "rw-spark");
  const figure = el("figure", undefined, "rw-chart");
  const legend = el("figcaption", undefined, "rw-tools");
  figure.append(c, legend);
  c.width = 640;
  c.height = 90;
  const ctx = c.getContext("2d");
  const starts = times?.filter((a) => a.length).map((a) => a[0]) || [];
  const ends = times?.filter((a) => a.length).map((a) => a.at(-1)) || [];
  const first = starts.length ? Math.min(...starts) : 0,
    last = ends.length ? Math.max(...ends) : 0;
  series.forEach((values, i) => {
    // Monitoring compares percentages; SQL result charts keep their native numeric range.
    const max = labels ? 100 : Math.max(1, ...values),
      min = labels ? 0 : Math.min(0, ...values);
    const color =
      ["#3b5bfd", "#13836a", "#b05029", "#9148a7"][i] ||
      `hsl(${(i * 137) % 360} 62% 42%)`;
    ctx.strokeStyle = color;
    if (labels) {
      const key = el("span", labels[i], "rw-chart-key");
      key.style.borderColor = color;
      legend.append(key);
    }
    ctx.lineWidth = 2;
    ctx.beginPath();
    let connected = false;
    values.forEach((v, j) => {
      // A failed sample leaves a gap. Align hosts on the actual sample times.
      if (!Number.isFinite(v)) {
        connected = false;
        return;
      }
      const fraction = times
        ? (times[i][j] - first) / Math.max(1, last - first)
        : j / Math.max(values.length - 1, 1);
      const x = 2 + fraction * 636,
        y = 86 - ((v - min) / (max - min)) * 82;
      if (connected) ctx.lineTo(x, y);
      else {
        ctx.moveTo(x, y);
        ctx.fillStyle = color;
        ctx.fillRect(x - 1, y - 1, 2, 2);
      }
      connected = true;
    });
    ctx.stroke();
  });
  if (labels) legend.prepend(el("small", "0–100%"));
  if (times && starts.length) {
    const range = el(
      "small",
      [first, last]
        .filter((v, i) => !i || v !== first)
        .map((v) => new Date(v * 1000).toLocaleTimeString())
        .join(" – "),
      "rw-time-range",
    );
    legend.append(range);
  }
  return figure;
}
export function monitor(ui, generation) {
  const {
    t,
    el,
    dialog,
    api,
    state,
    content,
    host,
    select,
    actionButton,
    link,
    empty,
  } = ui;
  const selected = host();
  const address = (id) =>
    "/remote/monitor" + (id ? "?host=" + encodeURIComponent(id) : "");
  let timer,
    closed = false,
    table = new URLSearchParams(location.search).get("layout") === "table";
  let latest = {},
    members = [],
    instance = "",
    version = "",
    refresh = Promise.resolve();
  const alerts = new Map(),
    cleanups = [];
  const controls = el("div", undefined, "rw-monitor-tools"),
    actions = el("div", undefined, "rw-row-actions");
  const picker = select(
    [
      ["", t("全部主机", "All hosts")],
      ...state.catalog.Hosts.map((h) => [h.ID, h.Name]),
    ],
    selected?.ID,
    (id) => location.assign(address(id)),
  );
  picker.setAttribute("aria-label", t("选择主机", "Select host"));
  const scope = el("div", undefined, "rw-monitor-scope");
  scope.append(ui.icon("server"), picker);
  controls.append(scope, actions);
  const pollStatus = el(
    "p",
    t("正在读取采样…", "Loading samples…"),
    "rw-monitor-status",
  );
  pollStatus.setAttribute("role", "status");
  const list = el("div");
  content.append(controls, pollStatus, list);
  const viewButtons = [];
  if (!selected) {
    const group = el("div", undefined, "rw-view-switch");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", t("显示方式", "View"));
    for (const [isTable, label, glyph] of [
      [false, t("卡片", "Cards"), "layout-grid"],
      [true, t("表格", "Table"), "table"],
    ]) {
      const b = actionButton(
        label,
        () => {
          table = isTable;
          const url = new URL(location.href);
          if (table) url.searchParams.set("layout", "table");
          else url.searchParams.delete("layout");
          history.replaceState(history.state, "", url);
          paint();
        },
        glyph,
        "button button--quiet",
      );
      viewButtons.push([b, isTable]);
      group.append(b);
    }
    actions.append(group);
  }
  const wall = actionButton(
    "",
    () => fullscreen.toggle(),
    "maximize",
    "button button--quiet",
  );
  wall.dataset.enterLabel = t("全屏", "Fullscreen");
  wall.dataset.exitLabel = t("退出全屏", "Exit fullscreen");
  const fullscreen = window.ScriptBoardFullscreen(
    content,
    content,
    wall,
    cleanups,
  );
  const notifications = actionButton(
    "",
    async () => {
      try {
        await Notification.requestPermission();
      } finally {
        syncNotifications();
      }
    },
    "bell",
    "button button--quiet",
  );
  function syncNotifications() {
    const permission =
      window.isSecureContext && window.Notification?.permission;
    notifications.disabled = permission !== "default";
    notifications.title =
      permission === "granted"
        ? t("通知已允许", "Notifications allowed")
        : permission === "denied"
          ? t("通知已阻止", "Notifications blocked")
          : permission === "default"
            ? t("启用通知", "Enable notifications")
            : t("通知不可用", "Notifications unavailable");
    notifications.setAttribute("aria-label", notifications.title);
  }
  syncNotifications();
  actions.append(notifications, wall);
  const settingsLabel = t("采样设置", "Sampling settings");
  if (selected && !selected.Disabled)
    actions.append(
      actionButton(
        settingsLabel,
        options,
        "sliders-horizontal",
        "button button--primary",
      ),
    );
  async function options() {
    const opt = await api("monitor.config", { HostID: selected.ID });
    if (closed) return;
    const wasMuted = opt?.MutedUntil > Math.floor(Date.now() / 1000);
    const saved = await dialog(
      settingsLabel + " · " + selected.Name,
      [
        ["Enabled", t("启用采样", "Enable sampling"), "checkbox"],
        ["IntervalSeconds", t("采样间隔（秒）", "Sampling interval (seconds)"), "number"],
        ["CPU", t("CPU 阈值 (%)", "CPU threshold (%)"), "number"],
        ["Memory", t("内存阈值 (%)", "Memory threshold (%)"), "number"],
        [
          "Consecutive",
          t("连续异常次数", "Consecutive abnormal samples"),
          "number",
        ],
        ["mute", t("静默一小时", "Mute for one hour"), "checkbox"],
      ],
      {
        Enabled: true,
        IntervalSeconds: 15,
        CPU: 90,
        Memory: 90,
        Consecutive: 3,
        ...opt,
        mute: wasMuted,
      },
      t("保存", "Save"),
      {
        configure(form) {
          for (const k of ["CPU", "Memory"]) {
            const n = form.elements[k];
            n.min = 0;
            n.max = 100;
            n.step = "any";
          }
          const interval = form.elements.IntervalSeconds;
          interval.min = 5;
          interval.max = 3600;
          interval.required = true;
          form.elements.Consecutive.min = 1;
          form.elements.Consecutive.required = true;
        },
        submit(v) {
          return api("monitor.configure", {
            HostID: selected.ID,
            Monitor: {
              Enabled: v.Enabled,
              IntervalSeconds: v.IntervalSeconds,
              CPU: v.CPU,
              Memory: v.Memory,
              Consecutive: v.Consecutive,
              MutedUntil: v.mute
                ? wasMuted
                  ? opt.MutedUntil
                  : Math.floor(Date.now() / 1000) + 3600
                : 0,
            },
          });
        },
      },
    );
    if (saved) await update();
  }
  if (selected && !selected.Disabled) {
    const section = el("details", undefined, "rw-diagnostics"),
      bar = el("div", undefined, "rw-tools"),
      output = el("pre");
    output.hidden = true;
    output.setAttribute("role", "status");
    section.append(
      el("summary", t("主机诊断", "Host diagnostics")),
      bar,
      output,
    );
    content.append(section);
    let request = 0;
    for (const [type, label] of [
      ["logs", t("日志", "Logs")],
      ["processes", t("进程", "Processes")],
      ["services", t("服务", "Services")],
      ["containers", t("容器", "Containers")],
    ]) {
      if (type === "containers" && selected.Platform === "windows") continue;
      const tool = actionButton(
        label,
        async () => {
          const seq = ++request;
          for (const b of bar.querySelectorAll("[aria-pressed]"))
            b.setAttribute("aria-pressed", String(b === tool));
          output.hidden = false;
          output.textContent = t("正在读取…", "Loading…");
          try {
            const result = await api("monitor.detail", {
              HostID: selected.ID,
              Name: type,
            });
            if (!closed && seq === request)
              output.textContent = result?.trim() || t("无记录", "No records");
          } catch (e) {
            if (!closed && seq === request) output.textContent = e.message;
          }
        },
        null,
        "button button--quiet",
      );
      bar.append(tool);
      tool.setAttribute("aria-pressed", "false");
    }
    if (selected.Platform !== "windows")
      bar.append(
        actionButton(
          t("服务操作", "Service control"),
          async () => {
            const done = await dialog(
              t("服务操作", "Service control") + " · " + selected.Name,
              [
                [
                  "Name",
                  t("类型", "Type"),
                  [
                    ["services", "systemd"],
                    ["containers", "Docker"],
                  ],
                ],
                [
                  "Value",
                  t("单元或容器名", "Unit or container"),
                  "text",
                  { required: true },
                ],
                [
                  "To",
                  t("动作", "Action"),
                  [
                    ["start", t("启动", "Start")],
                    ["stop", t("停止", "Stop")],
                  ],
                ],
              ],
              { Name: "services", To: "start" },
              t("执行", "Run"),
              {
                submit: (v) =>
                  api("monitor.control", { HostID: selected.ID, ...v }),
              },
            );
            if (done) {
              request++;
              for (const b of bar.querySelectorAll("[aria-pressed]"))
                b.setAttribute("aria-pressed", "false");
              output.hidden = false;
              output.textContent =
                done.Value +
                " · " +
                (done.To === "start"
                  ? t("已启动", "Started")
                  : t("已停止", "Stopped"));
            }
          },
          null,
          "button button--quiet",
        ),
      );
  }
  const cpu = "CPU",
    memory = t("内存", "Memory"),
    disk = t("磁盘", "Disk"),
    received = t("累计接收", "Received"),
    sent = t("累计发送", "Sent"),
    sampled = t("采样时间", "Sample time");
  function bytes(v) {
    if (!Number.isFinite(v)) return "—";
    const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
    const n = Math.min(
      units.length - 1,
      Math.floor(Math.log2(Math.max(1, v)) / 10),
    );
    return (
      (v / 1024 ** n).toLocaleString(undefined, { maximumFractionDigits: 1 }) +
      " " +
      units[n]
    );
  }
  const percent = (v) => (Number.isFinite(v) ? v.toFixed(1) + "%" : "—");
  function status(view, m) {
    if (!m) return [t("等待采样", "Awaiting sample"), "pending"];
    if (m.Error) return [t("采样失败", "Sample failed"), "error"];
    if (view.Alert === "threshold")
      return [t("超过阈值", "Threshold exceeded"), "warn"];
    return [t("正常", "Healthy"), "ok"];
  }
  function statusTag(view, m) {
    const [label, tone] = status(view, m);
    const tag = el("span", label, "rw-sample-state");
    tag.dataset.tone = tone;
    if (view.Options.MutedUntil > Date.now() / 1000)
      tag.append(el("small", t(" · 静默中", " · Muted")));
    return tag;
  }
  function summary(h) {
    const view = latest[h.ID],
      history = view.History,
      m = history.at(-1),
      valid = m && !m.Error ? m : null;
    const stamp = m ? new Date(m.Time * 1000).toLocaleTimeString() : "—";
    const values = [
      percent(valid?.CPU),
      percent(valid?.Memory),
      percent(valid?.Disk),
      bytes(valid?.RX),
      bytes(valid?.TX),
      stamp,
    ];
    const title = selected
      ? el("h2", h.Name)
      : link(h.Name, address(h.ID), "chevron-right", "rw-monitor-name");
    if (table && !selected) {
      const tr = el("tr"),
        titleCell = el("td"),
        statusCell = el("td");
      titleCell.append(title);
      statusCell.append(statusTag(view, m));
      tr.append(titleCell, statusCell, ...values.map((v) => el("td", v)));
      return tr;
    }
    const card = el("article", undefined, "rw-monitor-card");
    const head = el("header");
    head.append(title, statusTag(view, m));
    const metrics = el("dl", undefined, "rw-metrics");
    [cpu, memory, disk].forEach((name, i) => {
      const group = el("div");
      group.append(el("dt", name), el("dd", values[i]));
      metrics.append(group);
    });
    card.append(head, metrics);
    if ((selected || members.length === 1) && history.some((x) => !x.Error)) {
      card.append(
        chart(
          el,
          ["CPU", "Memory"].map((key) =>
            history.map((x) => (x.Error ? null : x[key])),
          ),
          [cpu, memory],
          [history.map((x) => x.Time), history.map((x) => x.Time)],
        ),
      );
    }
    const footer = el("dl", undefined, "rw-sample-foot");
    [received, sent, sampled].forEach((name, i) => {
      const g = el("div");
      g.append(el("dt", name), el("dd", values[i + 3]));
      footer.append(g);
    });
    card.append(footer);
    if (m?.Error) card.append(el("p", m.Error, "rw-sample-error"));
    return card;
  }
  function paint() {
    const focused = document.activeElement;
    const focusedLink = list.contains(focused)
      ? focused.getAttribute("href")
      : null;
    list.replaceChildren();
    for (const [b, value] of viewButtons)
      b.setAttribute("aria-pressed", String(table === value));
    syncNotifications();
    const active = members.filter((h) => latest[h.ID]?.Options.Enabled);
    const displayed = selected
      ? active.filter((h) => h.ID === selected.ID)
      : active;
    ui.root.querySelector("[data-rw-count]").textContent = selected
      ? selected.Login + "@" + selected.Address + ":" + selected.Port
      : t("监控中", "Monitored hosts") + " · " + active.length;
    if (!displayed.length) {
      const label = selected?.Disabled
        ? t("主机已停用", "Host disabled")
        : selected
          ? t("尚未启用采样", "Sampling is off")
          : t("暂无监控主机", "No monitored hosts");
      list.append(
        empty(
          label,
          "activity",
          !state.catalog.Hosts.length
            ? link(t("新建主机", "New host"), "/remote/hosts?new=1", "plus")
            : !selected
              ? actionButton(
                  t("选择主机", "Select host"),
                  () => {
                    picker.focus();
                    picker.showPicker?.();
                  },
                  null,
                  "button",
                )
              : null,
        ),
      );
    } else if (table && !selected) {
      const wrap = el("div", undefined, "rw-monitor-table"),
        grid = el("table", undefined, "rw-data"),
        thead = grid.createTHead().insertRow(),
        body = grid.createTBody();
      for (const name of [
        t("主机", "Host"),
        t("状态", "Status"),
        cpu,
        memory,
        disk,
        received,
        sent,
        sampled,
      ]) {
        const th = el("th", name);
        th.scope = "col";
        thead.append(th);
      }
      for (const h of displayed) body.append(summary(h));
      wrap.append(grid);
      list.append(wrap);
    } else {
      const cards = el("div", undefined, "rw-monitor-grid");
      for (const h of displayed) cards.append(summary(h));
      list.append(cards);
    }
    if (!selected && active.length > 1) {
      const series = active.filter((h) =>
        latest[h.ID].History.some((m) => !m.Error),
      );
      if (series.length > 1) {
        const comparison = el("section", undefined, "rw-comparison");
        comparison.append(
          el("h2", t("多主机 CPU 趋势", "CPU comparison")),
          chart(
            el,
            series.map((h) =>
              latest[h.ID].History.map((m) => (m.Error ? null : m.CPU)),
            ),
            series.map((h) => h.Name),
            series.map((h) => latest[h.ID].History.map((m) => m.Time)),
          ),
        );
        list.append(comparison);
      }
    }
    for (const h of active) {
      const v = latest[h.ID];
      if (
        v.Alert &&
        v.Options.MutedUntil <= Date.now() / 1000 &&
        alerts.get(h.ID) !== v.Alert &&
        window.Notification?.permission === "granted"
      ) {
        try {
          new Notification(h.Name, { body: status(v, v.History.at(-1))[0] });
        } catch (e) {
          pollStatus.textContent = e.message;
        }
      }
      alerts.set(h.ID, v.Alert);
    }
    window.ScriptBoardRenderIcons?.(list);
    if (focusedLink)
      Array.from(list.querySelectorAll("a"))
        .find((a) => a.getAttribute("href") === focusedLink)
        ?.focus({ preventScroll: true });
  }
  async function syncMonitor() {
    if (closed) return;
    const index = await api("monitor.index", { Version: version });
    if (closed || state.generation !== generation) return;
    pollStatus.textContent = "";
    if (!index.Changed) return;
    const list = index.Members || [];
    const previous = instance === index.Instance ? latest : {};
    const next = {};
    const changed = [];
    for (const member of list) {
      const old = previous[member.ID];
      if (
        old &&
        old.Sequence === member.Sequence &&
        old.Config === member.Config
      )
        next[member.ID] = old;
      else changed.push(member.ID);
    }
    for (let i = 0; i < changed.length; i += 4) {
      const cursors = {};
      for (const key of changed.slice(i, i + 4)) {
        const old = previous[key];
        cursors[key] = {
          Sequence: old?.Sequence || 0,
          Config: old?.Config || 0,
        };
      }
      const delta = await api("monitor.delta", {
        Version: instance,
        Cursors: cursors,
      });
      if (closed || state.generation !== generation) return;
      for (const [key, change] of Object.entries(delta)) {
        const kept = change.Reset ? [] : previous[key]?.History || [];
        next[key] = {
          ...change,
          History: kept.concat(change.History || []).slice(-240),
        };
      }
    }
    for (const key of alerts.keys()) if (!next[key]) alerts.delete(key);
    latest = next;
    members = list;
    version = index.Version;
    instance = index.Instance;
    paint();
  }
  function update() {
    refresh = refresh.catch(() => {}).then(syncMonitor);
    return refresh;
  }
  async function poll() {
    try {
      await update();
    } catch (e) {
      if (!closed) pollStatus.textContent = e.message;
    }
    if (!closed) timer = setTimeout(poll, 5000);
  }
  poll();
  return () => {
    closed = true;
    clearTimeout(timer);
    for (const cleanup of cleanups) cleanup();
  };
}
export async function databases(ui, generation) {
  const { t, el, button, dialog, api, state, content } = ui;
  const list = await api("db.list");
  if (state.generation !== generation) return;
  const open = el(
    "a",
    t("MySQL / Redis 管理", "MySQL / Redis management"),
    "rw-btn",
  );
  open.href = "/resources/databases";
  content.append(open);
  const databaseHosts = (selected) => [
    ["", t("直连", "Direct")],
    ...state.catalog.Hosts.filter((h) => !h.Disabled || h.ID === selected).map(
      (h) => [h.ID, h.Disabled ? h.Name + " · " + t("已停用", "Disabled") : h.Name],
    ),
  ];
  async function pg(d = {}) {
    const v = await dialog(
      "PostgreSQL",
      [
        ["Name", t("名称", "Name"), "text", { required: true }],
        ["Address", t("地址", "Address"), "text", { required: true }],
        ["Port", t("端口", "Port"), "number", { required: true }],
        ["HostID", t("SSH 跳板", "SSH jump host"), databaseHosts(d.HostID)],
        ["Database", t("数据库", "Database")],
        ["Login", t("用户名", "Username")],
        ["Password", t("密码", "Password"), "password"],
        ["CAPath", t("CA 证书路径", "CA certificate path")],
        [
          "TLS",
          "TLS",
          [
            ["verify-full", t("校验证书", "Verify identity")],
            ["disable", t("明文", "Plaintext")],
            [
              "require",
              t(
                "跳过证书验证（有中间人攻击风险）",
                "Skip certificate verification (man-in-the-middle risk)",
              ),
            ],
          ],
        ],
      ],
      {
        HostID: state.host,
        Port: 5432,
        TLS: "verify-full",
        Database: "postgres",
        ...d,
      },
      t("保存", "Save"),
      {
        configure(form) {
          form.elements.Port.min = "1";
          form.elements.Port.max = "65535";
        },
        submit: (values) => api("db.save", {
          Database: { ...values, Engine: "postgres", ID: d.ID || "" },
        }),
      },
    );
    if (v) ui.render();
  }
  content.append(button(t("新增 PostgreSQL", "New PostgreSQL"), () => pg()));
  const queries = state.queries ??= databaseQueries(ui);
  queries.update(list, state.host);
  const visible = state.host ? list.filter((d) => d.HostID === state.host) : list;
  if (!visible.length)
    content.append(ui.empty(t("暂无数据库连接", "No database connections"), "database"));
  for (const d of visible) {
    const row = el("div", undefined, "rw-panel"),
      bar = el("div", undefined, "rw-tools");
    row.append(
      el("strong", d.Name + " · " + d.Engine),
      el(
        "small",
        d.Address +
          ":" +
          d.Port +
          " · " +
          (state.catalog.Hosts.find((h) => h.ID === d.HostID)?.Name ||
            t("直连", "Direct")),
      ),
      bar,
    );
    content.append(row);
    if (d.Engine === "postgres") {
      bar.append(
        button(t("对象", "Objects"), () => queries.addQuery(d, true)),
        button(t("编辑", "Edit"), () => pg(d)),
        button(t("删除", "Delete"), async () => {
          if (await dialog(t("删除", "Delete") + " · " + d.Name, [])) {
            await api("db.delete", { ID: d.ID });
            ui.render();
          }
        }),
      );
    } else {
      const a = el("a", t("打开数据库", "Open database"), "rw-btn");
      a.href =
        "/resources/databases?engine=" +
        d.Engine +
        "&instance=" +
        encodeURIComponent(d.ID);
      bar.append(
        a,
        button(t("连接方式", "Connection"), async () => {
          const v = await dialog(
            d.Name,
            [["HostID", t("SSH 跳板", "SSH jump host"), databaseHosts(d.HostID)]],
            d,
            t("保存", "Save"),
            { submit: (values) => api("db.link", { Database: { ...d, ...values } }) },
          );
          if (v) ui.render();
        }),
      );
    }
    if (d.Engine !== "redis")
      bar.append(button(t("查询标签", "Query tab"), () => queries.addQuery(d)));
  }
  content.append(queries.element);
}

// The open editors belong to the desk; refreshing its connection list must preserve their drafts.
function databaseQueries(ui) {
  const { t, el, button, download, api } = ui;
  const queryArea = el("section", undefined, "rw-panel"),
    tabbar = el("div", undefined, "rw-tools"),
    editor = el("div"),
    tabs = [];
  const selected = new Map();
  let scope = "";
  queryArea.append(tabbar, editor);
  function visible(tab) {
    return !scope || tab.d.HostID === scope;
  }
  function activate(tab) {
    selected.set(scope, tab);
    tabbar.replaceChildren();
    for (const item of tabs.filter(visible)) {
      const b = button(
        item.d.Name + " · " + (tabs.indexOf(item) + 1),
        () => activate(item),
        "rw-tab",
      );
      b.setAttribute("aria-current", String(item === tab));
      tabbar.append(b);
    }
    editor.replaceChildren(...(tab ? [tab.body] : []));
    queryArea.hidden = !tab;
  }
  function addQuery(d, objects = false) {
    const tab = { d, body: el("div", undefined, "rw-panel"), page: 0 };
    tabs.push(tab);
    const query = el("textarea", undefined, "rw-area");
    query.value = objects ? "" : "SELECT 1";
    const schema = ui.input(t("数据库", "Database"), d.Database || "");
    const controls = el("div", undefined, "rw-tools"),
      result = el("div", undefined, "rw-scroll"),
      status = el("small"),
      previous = el("details"),
      executed = el("pre");
    previous.append(el("summary", t("结果来源", "Result source")), executed);
    function identifyResult() {
      previous.hidden = !tab.result || query.value === executed.textContent;
    }
    query.addEventListener("input", identifyResult);
    tab.body.append(query);
    if (d.Engine === "mysql") tab.body.append(schema);
    tab.body.append(controls, status, previous, result);
    function display() {
      result.replaceChildren();
      const data = tab.result;
      identifyResult();
      for (const control of resultActions) control.disabled = !data;
      if (!data) return;
      const grid = el("table", undefined, "rw-data"),
        head = el("tr");
      data.Columns.forEach((c) => head.append(el("th", c)));
      grid.append(head);
      for (const row of data.Rows.slice(tab.page * 50, (tab.page + 1) * 50)) {
        const line = el("tr");
        for (const v of row)
          line.append(el("td", v === null ? "NULL" : String(v)));
        grid.append(line);
      }
      result.append(grid);
      status.textContent =
        d.Name +
        " · " +
        data.Rows.length +
        (data.More ? "+" : "") +
        " · " +
        (tab.page + 1) +
        "/" +
        Math.max(1, Math.ceil(data.Rows.length / 50));
    }
    async function run(kind) {
      tab.controller?.abort();
      const c = new AbortController();
      const statement = query.value;
      tab.controller = c;
      // Each execution owns its results and exports, including errors and cancellations.
      tab.result = null;
      display();
      status.textContent = t("执行中", "Running");
      try {
        let data;
        if (d.Engine === "postgres")
          data = await api(
            kind === "objects" ? "db.objects" : "db.query",
            { ID: d.ID, Value: statement },
            c.signal,
          );
        else {
          const body = new URLSearchParams({
            csrf_token: ui.root.dataset.csrf,
            database: schema.value,
            statement,
            max_rows: "500",
          });
          const response = await fetch(
            "/resources/databases/instances/" +
              encodeURIComponent(d.ID) +
              "/sql",
            {
              method: "POST",
              body,
              headers: { Accept: "application/json" },
              signal: c.signal,
            },
          );
          if (!response.ok) {
            const error = response.headers.get("content-type")?.includes("json")
              ? await response.json()
              : {};
            throw Error(error.error?.message || response.statusText);
          }
          const v = await response.json();
          data = {
            Columns: v.Columns || [],
            Rows: (v.Rows || []).map((r) =>
              r.map((x) => (x.Null ? null : x.Text)),
            ),
            More: v.Truncated,
          };
        }
        c.signal.throwIfAborted();
        if (tab.controller === c) {
          tab.page = 0;
          tab.result = data;
          executed.textContent = kind === "objects" ? t("数据库对象", "Database objects") : statement;
          display();
        }
      } catch (e) {
        if (tab.controller === c)
          status.textContent =
            e.name === "AbortError" ? t("已取消", "Cancelled") : e.message;
      }
    }
    tab.run = button(t("执行", "Run"), () => run("query"), "rw-btn primary");
    const resultActions = [
      button("‹", () => {
        tab.page = Math.max(0, tab.page - 1);
        display();
      }),
      button("›", () => {
        if (tab.result)
          tab.page = Math.min(
            Math.max(0, Math.ceil(tab.result.Rows.length / 50) - 1),
            tab.page + 1,
          );
        display();
      }),
      button("CSV", () => {
        if (!tab.result) return;
        const q = (v) => '"' + String(v ?? "").replaceAll('"', '""') + '"';
        download(
          d.Name + ".csv",
          [tab.result.Columns, ...tab.result.Rows]
            .map((r) => r.map(q).join(","))
            .join("\r\n"),
          "text/csv",
        );
      }),
      button("JSON", () => {
        if (tab.result)
          download(
            d.Name + ".json",
            JSON.stringify(tab.result),
            "application/json",
          );
      }),
      button(t("图表", "Chart"), () => {
        if (!tab.result) return;
        const col = tab.result.Rows[0]?.findIndex(
          (v) => v !== null && v !== "" && Number.isFinite(Number(v)),
        );
        if (col >= 0)
          result.append(
            chart(el, [tab.result.Rows.map((r) => Number(r[col]) || 0)]),
          );
      }),
    ];
    const dispose = () => tab.controller?.abort();
    ui.abort.signal.addEventListener("abort", dispose, { once: true });
    controls.append(
      tab.run, button(t("取消", "Cancel"), dispose), ...resultActions,
      button(t("关闭", "Close"), () => {
        dispose();
        ui.abort.signal.removeEventListener("abort", dispose);
        tabs.splice(tabs.indexOf(tab), 1);
        for (const [key, value] of selected) if (value === tab) selected.delete(key);
        activate(tabs.filter(visible).at(-1));
      }),
    );
    display();
    activate(tab);
    if (objects) run("objects");
  }
  function update(list, host) {
    scope = host;
    for (const tab of tabs) {
      const connection = list.find((d) => d.ID === tab.d.ID && d.Engine === tab.d.Engine);
      if (connection) Object.assign(tab.d, connection);
      else tab.controller?.abort();
      tab.run.disabled = !connection;
      tab.run.title = connection ? "" : t("连接已删除", "Connection deleted");
    }
    const active = selected.get(scope);
    activate(active && visible(active) ? active : tabs.filter(visible).at(-1));
  }
  return { element: queryArea, addQuery, update };
}
