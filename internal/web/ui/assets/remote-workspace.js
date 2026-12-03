import { terminals } from "./terminals.js";
import { fileBrowser } from "./files.js";
import { connections, monitor, databases } from "./services.js";

export function mountWorkspace(root) {
  const zh = !document.documentElement.lang.startsWith("en");
  const t = (cn, en) => (zh ? cn : en);
  const get = (s) => root.querySelector(s);
  const query = new URLSearchParams(location.search);
  const page = root.dataset.view;
  const directory = page === "hosts" && !query.get("host");
  const identitiesPage = directory && query.get("view") === "identities";
  const monitorPage = page === "monitor";
  const rulesPage = page === "forwards";
  const state = {
    catalog: { Hosts: [], Identities: [], Rules: [], Preferences: {} },
    host: query.get("host") || "",
    tab: {
      hosts: directory
        ? "directory"
        : query.get("tab") === "files"
          ? "files"
          : "terminal",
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
  function icon(name) {
    const glyph = el("span");
    glyph.dataset.lucide = name;
    glyph.setAttribute("aria-hidden", "true");
    return glyph;
  }
  function actionButton(label, fn, glyph, cls = "button") {
    const b = button(label, fn, cls);
    if (glyph) b.prepend(icon(glyph));
    return b;
  }
  function link(label, href, glyph, cls = "button button--quiet") {
    const a = el("a", label, cls);
    a.href = href;
    if (glyph) a.prepend(icon(glyph));
    return a;
  }
  function menu(label, actions) {
    const details = el("details", undefined, "action-menu");
    const summary = el("summary");
    summary.setAttribute("aria-label", label);
    summary.title = label;
    summary.append(icon("ellipsis"));
    const body = el("div");
    body.append(...actions);
    body.addEventListener("click", () => {
      details.open = false;
    });
    details.append(summary, body);
    return details;
  }
  function empty(label, glyph, action) {
    const block = el("div", undefined, "rw-empty");
    block.append(icon(glyph), el("p", label));
    if (action) block.append(action);
    return block;
  }
  function hostURL(h, tab) {
    const path =
      { forward: "forwards", monitor: "monitor", database: "databases" }[tab] ||
      "hosts";
    const params = new URLSearchParams({ host: h.ID });
    if (tab === "files") params.set("tab", "files");
    return "/remote/" + path + "?" + params;
  }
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
  function dialog(
    title,
    fields,
    initial = {},
    confirm = t("保存", "Save"),
    { configure, submit } = {},
  ) {
    return new Promise((resolve) => {
      const d = el("dialog", undefined, "rw-drawer"),
        form = el("form"),
        head = el("header", undefined, "drawer-head"),
        body = el("div", undefined, "drawer-body");
      d.setAttribute("aria-label", title);
      const close = el("button", undefined, "icon-button x");
      close.type = "button";
      close.setAttribute("aria-label", t("关闭", "Close"));
      close.append(icon("x"));
      head.append(el("h2", title), close);
      d.append(head, form);
      form.append(body);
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
        n.name = key;
        const l = el("label", undefined, "rw-field");
        l.append(el("span", label), n);
        body.append(l);
        values.push([key, n, kind]);
      }
      if (configure) {
        configure(form);
        form.addEventListener("change", () => configure(form));
      }
      const cancel = button(
        t("取消", "Cancel"),
        () => d.close(),
        "button button--quiet",
      );
      const save = el("button", confirm, "button button--primary");
      save.type = "submit";
      const foot = el("footer", undefined, "drawer-foot");
      foot.append(cancel, save);
      const error = el("p", undefined, "rw-form-error");
      error.setAttribute("role", "alert");
      body.append(error);
      form.append(foot);
      close.onclick = () => d.close();
      function outside(event) {
        const r = d.getBoundingClientRect();
        return (
          event.target === d &&
          (event.clientX < r.left ||
            event.clientX > r.right ||
            event.clientY < r.top ||
            event.clientY > r.bottom)
        );
      }
      let pressedBackdrop = false;
      d.onpointerdown = (e) => {
        pressedBackdrop = outside(e);
      };
      d.onclick = (e) => {
        if (pressedBackdrop && outside(e) && !save.disabled) d.close();
      };
      const dismiss = () => d.close();
      abort.signal.addEventListener("abort", dismiss, { once: true });
      d.addEventListener("cancel", (e) => {
        if (save.disabled) e.preventDefault();
      });
      let value = null;
      form.onsubmit = async (e) => {
        e.preventDefault();
        if (save.disabled) return;
        const draft = {};
        for (const [k, n, kind] of values)
          draft[k] =
            kind === "checkbox"
              ? n.checked
              : kind === "number"
                ? Number(n.value)
                : n.value;
        if (submit) {
          save.disabled = cancel.disabled = close.disabled = true;
          form.setAttribute("aria-busy", "true");
          error.textContent = "";
          try {
            await submit(draft);
          } catch (e) {
            error.textContent = window.ScriptBoardStepUpCancelled?.(e)
              ? t("已取消身份验证", "Verification cancelled")
              : e.message;
            error.scrollIntoView({ block: "nearest" });
            return;
          } finally {
            form.removeAttribute("aria-busy");
            save.disabled = cancel.disabled = close.disabled = false;
          }
        }
        value = draft;
        d.close();
      };
      d.onclose = () => {
        abort.signal.removeEventListener("abort", dismiss);
        d.remove();
        resolve(value);
      };
      (document.fullscreenElement || root).append(d);
      const first = Array.from(
        body.querySelectorAll("input,select,textarea"),
      ).find((n) => !n.disabled && !n.closest("[hidden]"));
      (first || cancel).autofocus = true;
      window.ScriptBoardRenderIcons?.(head);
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
    icon,
    actionButton,
    link,
    menu,
    empty,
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
  if (!rulesPage && !monitorPage && !identitiesPage) {
    const scopeLabel = t("筛选主机", "Filter hosts");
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
    get(".rw-filter select").setAttribute("aria-label", scopeLabel);
    search.oninput = list;
  }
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
    if (!hosts.length) {
      out.append(
        empty(
          state.catalog.Hosts.length
            ? t("没有匹配的主机", "No matching hosts")
            : t("尚无 SSH 主机", "No SSH hosts"),
          "server",
        ),
      );
    }
    if (page === "databases") {
      const all = link(t("全部数据库", "All databases"), "/remote/databases", "database", "rw-host");
      all.setAttribute("aria-current", String(!state.host));
      out.prepend(all);
    }
    for (const [folder, members] of groups) {
      out.append(
        el(
          "h3",
          recent ? t("最近连接", "Recent") : folder || t("未分组", "Ungrouped"),
        ),
      );
      for (const h of members)
        out.append(directory ? hostRow(h) : hostButton(h));
    }
    window.ScriptBoardRenderIcons?.(out);
  }
  function hostRow(h) {
    const row = el("article", undefined, "rw-inventory-row");
    const title = el("div", undefined, "rw-inventory-name");
    title.append(icon("server"), el("strong", h.Name));
    if (h.Favorite) title.append(el("small", t("收藏", "Favorite"), "rw-dim"));
    const address = el("div", undefined, "rw-endpoint");
    address.append(
      el("code", h.Login + "@" + h.Address + ":" + h.Port),
      el(
        "small",
        [
          { linux: "Linux", windows: "Windows" }[h.Platform] || h.Platform,
          h.Tags,
        ]
          .filter(Boolean)
          .join(" · "),
        "rw-dim",
      ),
    );
    const actions = el("div", undefined, "rw-row-actions");
    if (h.Disabled) actions.append(el("span", t("停用", "Disabled"), "pill"));
    else if (!h.Fingerprint)
      actions.append(
        actionButton(
          t("确认指纹", "Confirm fingerprint"),
          () => verify(h),
          "key-round",
        ),
      );
    else
      actions.append(
        link(t("终端", "Terminal"), hostURL(h, "terminal"), "terminal"),
        link(t("文件", "Files"), hostURL(h, "files"), "folder-open"),
      );
    actions.append(hostMenu(h));
    row.append(title, address, actions);
    return row;
  }
  function hostMenu(h) {
    const actions = [
      button(t("编辑", "Edit"), () => edit(h)),
      button(t("复制", "Duplicate"), () => edit(h, true)),
    ];
    if (!h.Disabled)
      actions.push(
        button(t("测试连接", "Test connection"), () => verify(h)),
        link(t("端口转发", "Port forwarding"), hostURL(h, "forward")),
        link(t("数据库", "Databases"), hostURL(h, "database")),
        link(t("监控", "Monitor"), hostURL(h, "monitor")),
      );
    actions.push(button(t("删除", "Delete"), () => removeHost(h)));
    return menu(h.Name + " · " + t("更多操作", "More actions"), actions);
  }
  function hostButton(h) {
    const href = hostURL(h, state.tab);
    const b = page === "databases"
      ? link("", href, null, "rw-host")
      : button("", () => location.assign(href), "rw-host");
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
  async function credentials(item) {
    const password = t("密码", "Password"),
      key = t("私钥", "Private key");
    const title = item
      ? t("更换凭据", "Replace credentials") + " · " + item.Name
      : t("新建身份", "New identity");
    const changed = await dialog(
      title,
      [
        ...(item
          ? []
          : [["Name", t("名称", "Name"), "text", { required: true }]]),
        [
          "method",
          t("认证方式", "Authentication"),
          [
            ["key", key],
            ["password", password],
            ["both", t("私钥和密码", "Private key and password")],
          ],
        ],
        ["PrivateKey", key, "area"],
        ["Passphrase", t("私钥口令", "Key passphrase"), "password"],
        ["Password", password, "password"],
      ],
      { method: "key" },
      item ? t("更换凭据", "Replace credentials") : t("创建", "Create"),
      {
        configure(form) {
          const method = form.elements.method.value;
          for (const name of ["PrivateKey", "Passphrase", "Password"]) {
            const field = form.elements[name];
            field.disabled =
              name === "Password" ? method === "key" : method === "password";
            field.closest("label").hidden = field.disabled;
            field.required = !field.disabled && name !== "Passphrase";
            field.autocomplete = "new-password";
            field.spellcheck = false;
          }
        },
        submit(v) {
          return api(item ? "identity.replace" : "identity.save", {
            Identity: item ? { ID: item.ID } : { Name: v.Name },
            Credential: {
              PrivateKey: v.method === "password" ? "" : v.PrivateKey,
              Passphrase: v.method === "password" ? "" : v.Passphrase,
              Password: v.method === "key" ? "" : v.Password,
            },
          });
        },
      },
    );
    if (changed) await refresh();
  }
  async function renameIdentity(item) {
    const changed = await dialog(
      t("重命名", "Rename") + " · " + item.Name,
      [["Name", t("名称", "Name"), "text", { required: true }]],
      item,
      t("保存", "Save"),
      {
        submit: ({ Name }) =>
          api("identity.rename", { Identity: { ID: item.ID, Name } }),
      },
    );
    if (changed) await refresh();
  }
  async function removeIdentity(item) {
    if (
      await dialog(
        t("删除身份", "Delete identity") + " · " + item.Name,
        [],
        {},
        t("删除", "Delete"),
        { submit: () => api("identity.delete", { ID: item.ID }) },
      )
    )
      await refresh();
  }
  function listIdentities() {
    const identities = state.catalog.Identities;
    if (!identities.length)
      content.append(
        empty(t("尚无 SSH 身份", "No SSH identities"), "key-round"),
      );
    for (const item of identities) {
      const hosts = state.catalog.Hosts.filter((h) => h.Identity === item.ID);
      const row = el("article", undefined, "rw-inventory-row");
      const title = el("div", undefined, "rw-inventory-name");
      title.append(icon("key-round"), el("strong", item.Name));
      const usage = el("div", undefined, "rw-endpoint");
      usage.append(
        el(
          "small",
          hosts.length
            ? t("关联主机", "Linked hosts")
            : t("尚未关联主机", "No linked hosts"),
          "rw-dim",
        ),
      );
      if (hosts.length)
        usage.append(el("span", hosts.map((h) => h.Name).join(" · ")));
      const actions = el("div", undefined, "rw-row-actions");
      const remove = button(t("删除", "Delete"), () => removeIdentity(item));
      remove.disabled = hosts.length > 0;
      if (remove.disabled)
        remove.title = t(
          "请先在关联主机中更换身份",
          "Change the identity on the linked hosts first",
        );
      actions.append(
        actionButton(
          t("重命名", "Rename"),
          () => renameIdentity(item),
          "pencil",
          "button button--quiet",
        ),
        actionButton(
          t("更换凭据", "Replace credentials"),
          () => credentials(item),
          "key-round",
          "button button--quiet",
        ),
        menu(item.Name + " · " + t("更多操作", "More actions"), [remove]),
      );
      row.append(title, usage, actions);
      content.append(row);
    }
  }
  async function edit(h = {}, copy = false) {
    const values = await dialog(
      copy
        ? t("复制主机", "Duplicate host")
        : h.ID
          ? t("编辑主机", "Edit host") + " · " + h.Name
          : t("新建主机", "New host"),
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
      t("保存", "Save"),
      {
        submit: (draft) =>
          api("host.save", { Host: { ...draft, ID: copy ? "" : h.ID || "" } }),
      },
    );
    if (values) await refresh();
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
    if (ticket === action && (directory || state.host === h.ID) && state.alive)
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
  async function removeHost(h) {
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
  }
  const global = get("[data-global]");
  if (directory) {
    const tabs = el("nav", undefined, "mtabs");
    tabs.setAttribute("aria-label", t("主机管理", "Hosts"));
    for (const [label, url, glyph, current] of [
      [t("SSH 主机", "SSH hosts"), "/remote/hosts", "server", !identitiesPage],
      [
        t("SSH 身份", "SSH identities"),
        "/remote/hosts?view=identities",
        "key-round",
        identitiesPage,
      ],
    ]) {
      const a = link(label, url, glyph, "");
      if (current) a.setAttribute("aria-current", "page");
      tabs.append(a);
    }
    get(".rw-layout").before(tabs);
  }
  if (identitiesPage)
    global.append(
      actionButton(
        t("新建身份", "New identity"),
        () => credentials(),
        "plus",
        "button button--primary",
      ),
    );
  else if (directory)
    global.append(
      actionButton(
        t("导入 OpenSSH", "Import OpenSSH"),
        importConfig,
        "upload",
        "button button--quiet",
      ),
      actionButton(
        t("导出 JSON", "Export JSON"),
        () =>
          download(
            "ssh-hosts.json",
            JSON.stringify(state.catalog.Hosts, null, 2),
            "application/json",
          ),
        "download",
        "button button--quiet",
      ),
      actionButton(
        t("新建主机", "New host"),
        () => edit(),
        "plus",
        "button button--primary",
      ),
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
    content.replaceChildren();
    const standalone = rulesPage || monitorPage || identitiesPage;
    root.dataset.surface = identitiesPage
      ? "identities"
      : monitorPage
        ? "monitor"
        : rulesPage
          ? "rules"
          : directory
            ? "directory"
            : "desk";
    get(".rw-index").hidden = standalone;
    get(".rw-desk").hidden = directory && !identitiesPage;
    const count = get("[data-rw-count]");
    if (identitiesPage)
      count.textContent =
        state.catalog.Identities.length + t(" 个身份", " identities");
    else if (directory)
      count.textContent =
        state.catalog.Hosts.length +
        t(" 台主机", state.catalog.Hosts.length === 1 ? " host" : " hosts");
    if (!standalone) list();
    if (directory || standalone) {
      desk.show(false);
      get(".rw-head").hidden = true;
      get(".rw-nav").hidden = true;
      if (rulesPage) {
        global.replaceChildren();
        cleanupView = connections(ui, state.generation);
      } else if (monitorPage) cleanupView = monitor(ui, state.generation);
      else if (identitiesPage) listIdentities();
      window.ScriptBoardRenderIcons?.(root);
      return;
    }
    const h = host(),
      head = get(".rw-head");
    head.replaceChildren();
    const back = link(
      t("主机管理", "Hosts"),
      "/remote/hosts",
      "arrow-left",
      "button",
    );
    global.replaceChildren(back);
    if (page === "hosts" && h) {
      get("h1").textContent = h.Name;
      count.textContent = h.Login + "@" + h.Address + ":" + h.Port;
      head.hidden = true;
      global.append(hostMenu(h));
    } else if (h) {
      head.hidden = false;
      const info = el("div");
      info.append(
        el("h2", h.Name),
        el("small", h.Login + "@" + h.Address + ":" + h.Port),
      );
      head.append(info, hostMenu(h));
    }
    if (!h) head.hidden = true;
    const nav = get(".rw-nav");
    nav.hidden = !h;
    nav.replaceChildren();
    for (const [key, cn, en] of [
      ["terminal", "终端", "Terminal"],
      ["files", "文件", "Files"],
      ["forward", "端口转发", "Forwarding"],
      ["database", "数据库", "Databases"],
      ["monitor", "监控", "Monitor"],
    ]) {
      if (!h) continue;
      const b = link(t(cn, en), hostURL(h, key), null, "rw-tab");
      if (state.tab === key) b.setAttribute("aria-current", "page");
      nav.append(b);
    }
    desk.show(state.tab === "terminal");
    const v = state.generation;
    const reportLoadError = (error) => {
      if (state.alive && state.generation === v && error.name !== "AbortError")
        message(error.message);
    };
    if (state.tab === "files" && h && !h.Disabled)
      fileBrowser(ui, h.ID, v).catch(reportLoadError);
    if (state.tab === "database") databases(ui, v).catch(reportLoadError);
    if (state.tab === "terminal" && h && !h.Disabled) desk.toolbar();
    if (page === "hosts" && h?.Disabled)
      content.append(empty(t("主机已停用", "Host disabled"), "server"));
    window.ScriptBoardRenderIcons?.(root);
  }
  if (page === "databases") root.switchDatabaseScope = (destination, push) => {
    if (destination.pathname !== "/remote/databases" || !state.alive) return false;
    const id = destination.searchParams.get("host") || "";
    if (id && !state.catalog.Hosts.some((h) => h.ID === id)) return false;
    if (push && destination.href !== location.href)
      history.pushState({ pjax: true }, "", destination.href);
    get(".rw-layout").hidden = false;
    state.host = id;
    render();
    return true;
  };
  async function refresh() {
    state.catalog = await api("catalog");
    if (state.host && !host() && !directory && !rulesPage) {
      get(".rw-layout").hidden = true;
      global.replaceChildren(
        link(t("主机管理", "Hosts"), "/remote/hosts", "arrow-left", "button"),
      );
      message(t("找不到这台主机", "Host not found"));
      window.ScriptBoardRenderIcons?.(root);
      return;
    }
    if (page !== "databases" && !monitorPage && !host()) state.host = saved("selected-host", "");
    if (page !== "databases" && !monitorPage && !host()) state.host = state.catalog.Hosts[0]?.ID || "";
    render();
  }
  handle(async () => {
    await refresh();
    if (directory && !identitiesPage && query.get("new") === "1") {
      const url = new URL(location.href);
      url.searchParams.delete("new");
      history.replaceState(history.state, "", url);
      await edit();
    }
    if (
      query.get("host") &&
      host() &&
      !rulesPage &&
      saved("selected-host", "") !== state.host
    ) {
      await pref("selected-host", state.host);
    }
    if (state.tab === "terminal" && host() && !host().Disabled)
      await desk.restore(host().ID);
  })();
  return () => {
    state.alive = false;
    abort.abort();
    cleanupView();
    desk.dispose();
  };
}
