let libraries;
function loadTerminal() {
  if (!libraries)
    libraries = (async () => {
      if (!document.querySelector("link[data-xterm]")) {
        const css = document.createElement("link");
        css.rel = "stylesheet";
        css.href = "/assets/remote/xterm.css";
        css.dataset.xterm = "";
        document.head.append(css);
      }
      for (const [key, file] of [
        ["Terminal", "xterm.js"],
        ["FitAddon", "addon-fit.js"],
        ["SearchAddon", "addon-search.js"],
      ]) {
        if (window[key]) continue;
        await new Promise((ok, fail) => {
          const script = document.createElement("script");
          script.src = "/assets/remote/" + file;
          script.onload = ok;
          script.onerror = () => fail(Error("Unable to load " + file));
          document.head.append(script);
        });
      }
    })().catch((e) => {
      libraries = undefined;
      throw e;
    });
  return libraries;
}
export function terminals(ui, node) {
  const {
    t,
    el,
    button,
    select,
    input,
    dialog,
    api,
    message,
    handle,
    state,
    pref,
    saved,
  } = ui;
  const tabs = el("nav", undefined, "rw-tabbar"),
    grid = el("div", undefined, "rw-terminal-grid"),
    keys = el("div", undefined, "rw-tools");
  node.append(tabs, grid, keys);
  let items = [],
    active,
    split = "single",
    disposed = false,
    shown = false,
    settings = {},
    persistQueue = Promise.resolve();
  const layout = () => ({
    split,
    active: active?.id,
    tabs: items.map((x) => ({ host: x.host, id: x.id, name: x.name })),
  });
  function persist() {
    const value = layout();
    const generation = state.generation;
    persistQueue = persistQueue
      .catch(() => {})
      .then(() => state.alive && pref("current-layout", value));
    persistQueue.catch((e) => {
      if (state.alive && generation === state.generation) message(e.message);
    });
  }
  function paint() {
    tabs.replaceChildren();
    keys.hidden = !active;
    for (const control of ui.content.querySelectorAll(
      "[data-terminal-session]",
    ))
      control.disabled = !active;
    node.classList.toggle("rw-no-session", !active);
    grid.classList.toggle("vertical", split === "vertical");
    for (const item of items) {
      const b = button(
        item.name + " · " + item.status,
        () => focus(item),
        "rw-tab",
      );
      b.setAttribute("aria-current", String(active === item));
      tabs.append(b);
      item.pane.hidden = !shown || (split === "single" && active !== item);
      item.pane.classList.toggle("focus", active === item);
      if (!item.pane.hidden)
        requestAnimationFrame(() => {
          if (item.pane.clientWidth > 0) item.fit.fit();
        });
    }
  }
  function focus(item) {
    active = item;
    if (state.host !== item.host) {
      state.host = item.host;
      const url = new URL(location.href);
      url.searchParams.set("host", item.host);
      history.replaceState(history.state, "", url);
      ui.render();
    }
    paint();
    item.term.focus();
    persist();
  }
  function attach(item) {
    if (disposed || item.closed || !item.id) return;
    const url = new URL("/remote/terminal", location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("id", item.id);
    url.searchParams.set("offset", item.offset);
    const ws = new WebSocket(url);
    item.ws = ws;
    ws.onopen = () => {
      item.status = t("已连接", "Connected");
      paint();
      ws.send(
        JSON.stringify({
          Type: "resize",
          Cols: item.term.cols,
          Rows: item.term.rows,
        }),
      );
    };
    ws.onmessage = ({ data }) => {
      const msg = JSON.parse(data);
      if (msg.Offset !== item.offset)
        item.term.writeln(
          "\r\n[" + t("部分输出已过期", "Older output expired") + "]",
        );
      if (msg.Data)
        item.term.write(
          Uint8Array.from(atob(msg.Data), (c) => c.charCodeAt(0)),
        );
      item.offset = msg.Next;
      item.retries = 0;
      if (msg.Ended) {
        item.closed = true;
        item.status = t("已结束", "Exited");
        paint();
      }
    };
    ws.onclose = () => {
      if (disposed || item.closed) return;
      item.retries++;
      if (item.retries > 5) {
        item.status = t("已断开", "Disconnected");
        paint();
        return;
      }
      item.status = t("重连中", "Reconnecting");
      paint();
      item.timer = setTimeout(
        () => attach(item),
        Math.min(8000, 300 * 2 ** item.retries),
      );
    };
  }
  async function add(host, id, name, remember = true) {
    await loadTerminal();
    if (disposed) return;
    if (!id)
      id = await api("terminal.open", { HostID: host, Cols: 80, Rows: 24 });
    if (disposed) return;
    const pane = el("div", undefined, "rw-term");
    grid.append(pane);
    const term = new window.Terminal({
      fontSize: settings.size || 14,
      fontFamily: settings.font || "Consolas, monospace",
      theme: settings.light
        ? { background: "#f5f5f5", foreground: "#202428" }
        : { background: "#15181f", foreground: "#e7e9ef" },
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 5000,
    });
    const fit = new window.FitAddon.FitAddon(),
      search = new window.SearchAddon.SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    term.open(pane);
    const item = {
      term,
      fit,
      search,
      pane,
      id,
      host,
      name:
        name || state.catalog.Hosts.find((h) => h.ID === host)?.Name || host,
      offset: 0,
      status: t("连接中", "Connecting"),
      retries: 0,
    };
    items.push(item);
    active = item;
    const send = (obj) => {
      if (item.ws?.readyState === 1) item.ws.send(JSON.stringify(obj));
    };
    item.send = send;
    term.onData((Text) => send({ Type: "input", Text }));
    term.onResize(({ cols, rows }) =>
      send({ Type: "resize", Cols: cols, Rows: rows }),
    );
    term.parser.registerOscHandler(7, (value) => {
      try {
        const u = new URL(value);
        if (u.protocol === "file:") item.cwd = decodeURIComponent(u.pathname);
      } catch {}
      return true;
    });
    pane.onpointerdown = () => {
      if (active !== item) focus(item);
    };
    item.observer = new ResizeObserver(() => {
      if (!pane.hidden && pane.clientWidth) fit.fit();
    });
    item.observer.observe(pane);
    paint();
    attach(item);
    if (remember) persist();
  }
  function drop(item) {
    item.closed = true;
    clearTimeout(item.timer);
    item.ws?.close();
    item.observer.disconnect();
    item.term.dispose();
    item.pane.remove();
    items = items.filter((x) => x !== item);
    if (active === item) active = items.at(-1);
  }
  async function restoreLayout(value) {
    for (const item of [...items]) drop(item);
    split = value?.split || "single";
    for (const tab of value?.tabs || []) {
      if (state.catalog.Hosts.some((h) => h.ID === tab.host && !h.Disabled))
        await add(tab.host, tab.id, tab.name, false);
    }
    active = items.find((i) => i.id === value?.active) || items[0];
    paint();
  }
  async function snippets() {
    const list = saved("snippets", []);
    const choice = await dialog(t("命令片段", "Snippets"), [
      [
        "id",
        t("片段", "Snippet"),
        [
          ["", t("新建", "New")],
          ...list.map((v, i) => [String(i), v.group + " / " + v.name]),
        ],
      ],
    ]);
    if (!choice) return;
    if (choice.id === "") {
      const v = await dialog(t("新建片段", "New snippet"), [
        ["group", t("分组", "Group")],
        ["name", t("名称", "Name")],
        [
          "text",
          t("命令（变量用 {{name}}）", "Command (variables use {{name}})"),
          "area",
        ],
      ]);
      if (v?.name) await pref("snippets", [...list, v]);
      return;
    }
    const v = list[Number(choice.id)];
    const names = [
      ...new Set([...v.text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1])),
    ];
    let command = v.text;
    if (names.length) {
      const values = await dialog(
        v.name,
        names.map((n) => [n, n]),
      );
      if (!values) return;
      command = command.replace(/\{\{(\w+)\}\}/g, (_, n) => values[n]);
    }
    const result = await dialog(
      v.name,
      [["text", t("预览", "Preview"), "area"]],
      { text: command },
      t("插入终端", "Insert"),
    );
    if (result && active) active.term.paste(result.text);
  }
  function toolbar() {
    const box = el("div", undefined, "rw-tools rw-terminal-tools");
    ui.content.append(box);
    const sessionAction = (label, fn) => {
      const control = button(label, fn);
      control.dataset.terminalSession = "";
      control.disabled = !active;
      return control;
    };
    const open = () => {
      const h = ui.host();
      if (h && !h.Disabled) return add(h.ID);
    };
    box.append(
      button(t("连接", "Connect"), open, "rw-btn primary"),
      select(
        [
          ["single", t("标签", "Tabs")],
          ["horizontal", t("左右分屏", "Side by side")],
          ["vertical", t("上下分屏", "Stacked")],
        ],
        split,
        (v) => {
          split = v;
          paint();
          persist();
        },
      ),
      sessionAction(t("重连", "Reconnect"), async () => {
        if (active) {
          const old = active;
          await add(old.host);
          await api("terminal.close", { ID: old.id }).catch(() => {});
          drop(old);
          paint();
          persist();
        }
      }),
      sessionAction(t("关闭标签", "Close tab"), async () => {
        if (active) {
          const old = active;
          await api("terminal.close", { ID: old.id }).catch(() => {});
          drop(old);
          paint();
          persist();
        }
      }),
      button(t("布局", "Layouts"), async () => {
        const list = saved("named-layouts", {});
        const d = await dialog(t("工作区布局", "Layouts"), [
          [
            "saved",
            t("打开布局", "Open layout"),
            [["", "—"], ...Object.keys(list).map((k) => [k, k])],
          ],
          ["name", t("另存为", "Save as")],
        ]);
        if (d?.name) {
          list[d.name] = layout();
          await pref("named-layouts", list);
        } else if (d?.saved) {
          await restoreLayout(list[d.saved]);
          persist();
        }
      }),
      button(t("命令片段", "Snippets"), snippets),
      button(t("外观", "Appearance"), async () => {
        const d = await dialog(
          t("终端外观", "Terminal appearance"),
          [
            ["size", t("字号", "Size"), "number"],
            ["font", t("字体", "Font")],
            ["light", t("浅色", "Light theme"), "checkbox"],
          ],
          settings,
        );
        if (!d) return;
        settings = { ...d, size: Math.max(8, Math.min(36, d.size || 14)) };
        await pref("terminal-style", settings);
        for (const i of items) {
          i.term.options.fontSize = settings.size;
          i.term.options.fontFamily = settings.font || "monospace";
          i.term.options.theme = settings.light
            ? { background: "#f5f5f5", foreground: "#202428" }
            : { background: "#15181f", foreground: "#e7e9ef" };
        }
        paint();
      }),
    );
    const find = input(t("搜索输出", "Search output"));
    find.dataset.terminalSession = "";
    find.disabled = !active;
    find.onkeydown = (e) => {
      if (e.key === "Enter") active?.search.findNext(find.value);
    };
    box.append(
      find,
      sessionAction(t("复制", "Copy"), () =>
        navigator.clipboard.writeText(active?.term.getSelection() || ""),
      ),
      sessionAction(t("粘贴", "Paste"), async () =>
        active?.term.paste(await navigator.clipboard.readText()),
      ),
    );
    box.append(
      button(t("文件侧栏", "Files sidebar"), async () => {
        const existing = ui.content.querySelector(".rw-side-files");
        if (existing) {
          existing.remove();
          return;
        }
        const h = active?.host || state.host;
        if (!h) return;
        const side = el("aside", undefined, "rw-side-files");
        ui.content.append(side);
        state.filePath = active?.cwd || ".";
        const { fileBrowser } = await import("./files.js");
        await fileBrowser({ ...ui, content: side }, h, state.generation);
      }),
    );
  }
  for (const [l, ch] of [
    ["Esc", "\x1b"],
    ["Tab", "\t"],
    ["Ctrl+C", "\x03"],
    ["Ctrl+D", "\x04"],
    ["↑", "\x1b[A"],
    ["↓", "\x1b[B"],
    ["←", "\x1b[D"],
    ["→", "\x1b[C"],
  ])
    keys.append(button(l, () => active?.send({ Type: "input", Text: ch })));
  return {
    toolbar,
    show(v) {
      shown = v;
      node.hidden = !v;
      paint();
    },
    async restore(hostID) {
      settings = saved("terminal-style", {});
      await restoreLayout(saved("current-layout", {}));
      if (disposed || !hostID) return;
      const existing = items.find((i) => i.host === hostID && !i.closed);
      if (existing) focus(existing);
      else await add(hostID);
    },
    dispose() {
      disposed = true;
      for (const i of [...items]) drop(i);
    },
  };
}
