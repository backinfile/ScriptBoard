import { terminals } from "./terminals.js";
import { fileBrowser } from "./files.js";
import { connections, monitor, databases } from "./services.js";

export function mountWorkspace(root) {
  const zh = !document.documentElement.lang.startsWith("en");
  const t = (cn, en) => (zh ? cn : en);
  const get = (s) => root.querySelector(s);
  const state = {
    catalog: { Hosts: [], Identities: [], Rules: [], Preferences: {} },
    host: new URLSearchParams(location.search).get("host") || "",
    tab: {
      hosts: "terminal",
      forwards: "forward",
      monitor: "monitor",
      databases: "database",
    }[root.dataset.view],
    generation: 0,
    alive: true,
  };
  const content = get(".rw-content"),
    status = get(".rw-status");
  const abort = new AbortController();
  let action = 0;
  let renderedHost, renderedTab;
  const message = (v) => {
    if (root.isConnected) status.textContent = v || "";
  };
  const handle =
    (fn) =>
    async (...args) => {
      const ticket = ++action;
      message("");
      try {
        await fn(...args);
      } catch (e) {
        if (ticket === action && state.alive && e.name !== "AbortError")
          message(e.message);
      }
    };
  const el = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text !== undefined) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  const button = (label, fn, cls = "rw-btn") => {
    const b = el("button", label, cls);
    b.type = "button";
    b.addEventListener("click", handle(fn));
    return b;
  };
  const select = (choices, value, change) => {
    const n = el("select");
    for (const [v, l] of choices) n.add(new Option(l, v));
    n.value = value || "";
    if (change) n.onchange = handle(() => change(n.value));
    return n;
  };
  const input = (hint, value = "") => {
    const n = el("input");
    n.placeholder = hint;
    n.setAttribute("aria-label", hint);
    n.value = value;
    return n;
  };
  async function api(Action, fields = {}, signal = abort.signal) {
    return request(
      ["db.link", "db.save", "db.delete"].includes(Action)
        ? "/remote/database-config"
        : "/remote/api",
      { Action, ...fields },
      signal,
    );
  }
  async function request(url, data, signal = abort.signal) {
    const res = await (window.ScriptBoardFetchWithStepUp || fetch)(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-CSRF-Token": root.dataset.csrf,
      },
      body: JSON.stringify(data),
      signal,
    });
    const json = res.headers.get("content-type")?.includes("json");
    if (!res.ok) {
      const payload = json ? await res.json() : {};
      const code = payload.error?.code;
      const reason =
        code === "file_changed"
          ? t("文件已被修改", "File changed since opening")
          : payload.error?.message || res.statusText || String(res.status);
      const name = state.catalog.Hosts.find((h) => h.ID === data.HostID)?.Name;
      throw Object.assign(Error(name ? name + " · " + reason : reason), {
        code,
      });
    }
    if (!json)
      throw Error(t("请重新验证身份后重试", "Reauthenticate and try again"));
    return res.json();
  }
  function dialog(title, fields, initial = {}, confirm = t("保存", "Save")) {
    return new Promise((resolve) => {
      const d = el("dialog"),
        form = el("form");
      d.append(form);
      form.append(el("h2", title));
      const values = [];
      for (const [key, label, kind = "text", opts] of fields) {
        const n = Array.isArray(kind)
          ? select(kind, initial[key])
          : kind === "area"
            ? el("textarea")
            : el("input");
        if (n.tagName === "INPUT") n.type = kind;
        if (kind === "checkbox") n.checked = !!initial[key];
        else if (!Array.isArray(kind)) n.value = initial[key] ?? "";
        if (kind === "area") {
          n.rows = 6;
          n.className = "rw-area";
        }
        if (opts?.required) n.required = true;
        if (opts?.readOnly) n.readOnly = true;
        const l = el("label", undefined, "rw-field");
        l.append(el("span", label), n);
        form.append(l);
        values.push([key, n, kind]);
      }
      const cancel = button(t("取消", "Cancel"), () => d.close());
      const save = el("button", confirm, "rw-btn primary");
      save.type = "submit";
      const foot = el("footer");
      foot.append(cancel, save);
      form.append(foot);
      let value = null;
      form.onsubmit = (e) => {
        e.preventDefault();
        value = {};
        for (const [k, n, kind] of values)
          value[k] =
            kind === "checkbox"
              ? n.checked
              : kind === "number"
                ? Number(n.value)
                : n.value;
        d.close();
      };
      d.onclose = () => {
        d.remove();
        resolve(value);
      };
      root.append(d);
      d.showModal();
    });
  }
  function download(name, data, type) {
    const u = URL.createObjectURL(
      data instanceof Blob ? data : new Blob([data], { type }),
    );
    const a = el("a");
    a.href = u;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(u), 30000);
  }
  const host = () => state.catalog.Hosts.find((h) => h.ID === state.host);
  const hostOptions = () => [
    ["", t("直连", "Direct")],
    ...state.catalog.Hosts.map((h) => [h.ID, h.Name]),
  ];
  const pref = async (name, obj) => {
    const value = JSON.stringify(obj);
    await api("preference", { Name: name, Value: value });
    state.catalog.Preferences[name] = value;
  };
  const saved = (name, fallback) => {
    try {
      return JSON.parse(state.catalog.Preferences[name]) ?? fallback;
    } catch {
      return fallback;
    }
  };
  const ui = {
    root,
    state,
    t,
    el,
    button,
    select,
    input,
    dialog,
    api,
    request,
    download,
    message,
    handle,
    content,
    host,
    hostOptions,
    pref,
    saved,
    refresh,
    render,
    abort,
  };
  const desk = terminals(ui, get(".rw-sessions"));
  ui.desk = desk;
  let cleanupView = () => {};
  const search = input(
    t("搜索主机、分组、标签", "Search hosts, groups and tags"),
  );
  let filter = "all";
  get(".rw-filter").append(
    search,
    select(
      [
        ["all", t("全部主机", "All hosts")],
        ["favorite", t("收藏", "Favorites")],
        ["recent", t("最近连接", "Recent")],
      ],
      filter,
      (v) => {
        filter = v;
        list();
      },
    ),
  );
  search.oninput = list;
  function list() {
    const out = get(".rw-hosts");
    out.replaceChildren();
    const query = search.value.toLowerCase();
    const hosts = state.catalog.Hosts.filter(
      (h) =>
        (filter !== "favorite" || h.Favorite) &&
        (filter !== "recent" || h.Seen) &&
        [h.Name, h.Address, h.Folder, h.Tags]
          .join(" ")
          .toLowerCase()
          .includes(query),
    );
    // The catalog sorts favorites first, so a folder can span several runs.
    const recent = filter === "recent";
    if (recent) hosts.sort((a, b) => b.Seen - a.Seen);
    const groups = new Map();
    for (const h of hosts) {
      const key = recent ? "" : h.Folder;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(h);
    }
    for (const [folder, members] of groups) {
      out.append(
        el(
          "h3",
          recent ? t("最近连接", "Recent") : folder || t("未分组", "Ungrouped"),
        ),
      );
      for (const h of members) out.append(hostButton(h));
    }
  }
  function hostButton(h) {
    const b = button(
      "",
      async () => {
        state.host = h.ID;
        await pref("selected-host", h.ID);
        render();
      },
      "rw-host",
    );
    b.setAttribute("aria-current", String(h.ID === state.host));
    b.append(
      el("strong", h.Name),
      el(
        "small",
        h.Login +
          "@" +
          h.Address +
          (h.Disabled ? " · " + t("停用", "Disabled") : ""),
      ),
    );
    return b;
  }
  async function identity() {
    let selected;
    if (state.catalog.Identities.length) {
      const pick = await dialog(t("SSH 身份", "SSH identities"), [
        [
          "id",
          t("身份", "Identity"),
          [
            ["", t("新建", "New")],
            ...state.catalog.Identities.map((i) => [i.ID, i.Name]),
          ],
        ],
        ["remove", t("删除所选身份", "Delete selected identity"), "checkbox"],
      ]);
      if (!pick) return;
      selected = state.catalog.Identities.find((i) => i.ID === pick.id);
      if (pick.remove && selected) {
        await api("identity.delete", { ID: selected.ID });
        await refresh();
        return;
      }
    }
    const data = await dialog(
      t("SSH 身份", "SSH identity"),
      [
        ["Name", t("名称", "Name"), "text", { required: true }],
        ["Password", t("密码", "Password"), "password"],
        ["PrivateKey", t("私钥", "Private key"), "area"],
        ["Passphrase", t("私钥口令", "Passphrase"), "password"],
      ],
      selected || {},
    );
    if (data) {
      await api("identity.save", {
        Identity: { ID: selected?.ID || "", Name: data.Name },
        Credential: data,
      });
      await refresh();
    }
  }
  async function edit(h = {}, copy = false) {
    const values = await dialog(
      t("主机档案", "Host"),
      [
        ["Name", t("名称", "Name"), "text", { required: true }],
        ["Address", t("地址", "Address"), "text", { required: true }],
        ["Port", t("端口", "Port"), "number"],
        ["Login", t("用户名", "Username"), "text", { required: true }],
        [
          "Identity",
          t("身份", "Identity"),
          [
            ["", t("无", "None")],
            ...state.catalog.Identities.map((i) => [i.ID, i.Name]),
          ],
        ],
        [
          "Jump",
          t("跳板主机", "Jump host"),
          hostOptions().filter(([id]) => !id || id !== h.ID),
        ],
        ["Fingerprint", t("SSH 指纹", "SSH fingerprint")],
        ["Folder", t("分组", "Group")],
        ["Tags", t("标签", "Tags")],
        [
          "Platform",
          t("平台", "Platform"),
          [
            ["linux", "Linux"],
            ["windows", "Windows"],
          ],
        ],
        ["Favorite", t("收藏", "Favorite"), "checkbox"],
        ["Disabled", t("停用", "Disabled"), "checkbox"],
      ],
      {
        Port: 22,
        Platform: "linux",
        ...h,
        Name: copy ? h.Name + " (2)" : h.Name,
      },
    );
    if (values) {
      state.host = await api("host.save", {
        Host: { ...values, ID: copy ? "" : h.ID || "" },
      });
      await refresh();
    }
  }
  async function verify(h) {
    const ticket = action;
    const fp = await api("host.fingerprint", { HostID: h.ID });
    if (fp !== h.Fingerprint) {
      if (
        !(await dialog(
          h.Name + " · " + t("确认 SSH 指纹", "Confirm SSH fingerprint"),
          [["fingerprint", "SHA-256", "text", { readOnly: true }]],
          { fingerprint: fp },
          t("信任此指纹", "Trust fingerprint"),
        ))
      )
        return;
      await api("host.save", { Host: { ...h, Fingerprint: fp } });
      await refresh();
    }
    await api("host.test", { HostID: h.ID });
    if (ticket === action && state.host === h.ID && state.alive)
      message(h.Name + " · " + t("SSH 连接成功", "SSH connection succeeded"));
  }
  async function importConfig() {
    const data = await dialog(
      "OpenSSH config",
      [["text", t("配置", "Configuration"), "area"]],
      {},
      t("预览", "Preview"),
    );
    if (!data) return;
    const preset = await dialog(
      t("导入设置", "Import options"),
      [["login", t("缺省用户名", "Default username")]],
      { login: "root" },
      t("预览", "Preview"),
    );
    if (!preset) return;
    const fields = { Value: data.text, Name: preset.login };
    const plan = await api("host.import-preview", fields);
    const summary = plan
      .map(
        (h) =>
          (h.Existing ? t("更新", "Update") : t("新增", "Create")) +
          " · " +
          h.Name +
          "  " +
          h.Address +
          (h.Jump ? "  via " + h.Jump : ""),
      )
      .join("\n");
    if (
      !(await dialog(
        t("导入预览", "Import preview"),
        [
          [
            "summary",
            t("主机及跳板", "Hosts and jumps"),
            "area",
            { readOnly: true },
          ],
        ],
        { summary },
        t("导入", "Import"),
      ))
    )
      return;
    await api("host.import", fields);
    await refresh();
  }
  get("[data-global]").append(
    button(t("导入", "Import"), importConfig),
    button(t("导出", "Export"), () =>
      download(
        "ssh-hosts.json",
        JSON.stringify(state.catalog.Hosts, null, 2),
        "application/json",
      ),
    ),
    button(t("身份", "Identity"), identity),
    button(t("新建主机", "New host"), () => edit(), "rw-btn primary"),
  );
  function render() {
    if (!state.alive) return;
    if (renderedHost !== state.host || renderedTab !== state.tab) {
      message("");
      renderedHost = state.host;
      renderedTab = state.tab;
    }
    cleanupView();
    cleanupView = () => {};
    state.generation++;
    list();
    content.replaceChildren();
    const h = host(),
      head = get(".rw-head");
    head.replaceChildren();
    const info = el("div");
    info.append(
      el("h2", h?.Name || t("主机管理", "Hosts")),
      el("small", h ? h.Login + "@" + h.Address + ":" + h.Port : ""),
    );
    head.append(info);
    if (h) {
      const actions = el("div", undefined, "rw-tools");
      actions.append(
        button(t("测试连接", "Test"), () => verify(h)),
        button(t("编辑", "Edit"), () => edit(h)),
        button(t("复制", "Duplicate"), () => edit(h, true)),
        button(t("删除", "Delete"), async () => {
          const db = await api("db.list");
          const refs = [
            ...state.catalog.Rules.filter((r) => r.HostID === h.ID),
            ...db.filter((d) => d.HostID === h.ID),
            ...state.catalog.Hosts.filter((v) => v.Jump === h.ID),
          ].map((r) => r.Name);
          if (
            await dialog(
              t("删除主机", "Delete host") +
                " · " +
                h.Name +
                (refs.length ? " · " + refs.join(", ") : ""),
              [],
              {},
              t("删除", "Delete"),
            )
          ) {
            await api("host.delete", { HostID: h.ID });
            state.host = "";
            await refresh();
          }
        }),
      );
      head.append(actions);
    }
    const nav = get(".rw-nav");
    nav.replaceChildren();
    for (const [key, cn, en] of [
      ["terminal", "终端", "Terminal"],
      ["files", "文件", "Files"],
      ["forward", "端口转发", "Forwarding"],
      ["database", "数据库", "Databases"],
      ["monitor", "监控", "Monitor"],
    ]) {
      const b = button(
        t(cn, en),
        () => {
          state.tab = key;
          render();
        },
        "rw-tab",
      );
      b.setAttribute("aria-current", String(state.tab === key));
      nav.append(b);
    }
    desk.show(state.tab === "terminal");
    const v = state.generation;
    const reportLoadError = (error) => {
      if (state.alive && state.generation === v && error.name !== "AbortError")
        message(error.message);
    };
    if (state.tab === "files" && h)
      fileBrowser(ui, h.ID, v).catch(reportLoadError);
    if (state.tab === "forward") cleanupView = connections(ui, v);
    if (state.tab === "database") databases(ui, v).catch(reportLoadError);
    if (state.tab === "monitor") cleanupView = monitor(ui, v);
    if (state.tab === "terminal") desk.toolbar();
  }
  async function refresh() {
    state.catalog = await api("catalog");
    if (!host()) state.host = saved("selected-host", "");
    if (!host()) state.host = state.catalog.Hosts[0]?.ID || "";
    render();
  }
  handle(async () => {
    await refresh();
    await desk.restore();
  })();
  return () => {
    state.alive = false;
    abort.abort();
    cleanupView();
    desk.dispose();
  };
}
