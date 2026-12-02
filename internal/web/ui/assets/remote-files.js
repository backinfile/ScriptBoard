export async function fileBrowser(ui, hostID, generation) {
  const { t, el, button, input, select, api, dialog, state, message } = ui;
  const panels = el("div", undefined, "rw-files"),
    queue = el("div", undefined, "rw-list"),
    tools = el("div", undefined, "rw-tools");
  ui.content.append(tools, panels, queue);
  const panes = [];
  const active = () => state.generation === generation && state.alive;
  const join = (a, b) => a.replace(/\/$/, "") + "/" + b;
  const base64 = (bytes) => {
    let s = "";
    for (let i = 0; i < bytes.length; i += 8192)
      s += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(s);
  };
  const bytes = (s) => Uint8Array.from(atob(s || ""), (c) => c.charCodeAt(0));
  async function transfer(title, work) {
    const line = el("div", undefined, "rw-row"),
      label = el("span", title),
      progress = el("progress"),
      controller = new AbortController();
    queue.prepend(line);
    line.append(label, progress);
    const stop = button(t("取消", "Cancel"), () => controller.abort());
    line.append(stop);
    try {
      await work(controller.signal, (n, total) => {
        if (total) progress.max = total;
        progress.value = n;
      });
      progress.max = 1;
      progress.value = 1;
      stop.remove();
    } catch (e) {
      progress.remove();
      stop.remove();
      line.append(
        el("span", e.message),
        button(t("重试", "Retry"), () => transfer(title, work)),
      );
    }
  }
  async function upload(host, path, blob, signal, report, version = "") {
    const key = await api(
      "file.upload",
      { HostID: host, Path: path, Version: version },
      signal,
    );
    let done = false;
    try {
      for (let offset = 0; offset < blob.size; ) {
        const data = new Uint8Array(
          await blob.slice(offset, offset + 98304).arrayBuffer(),
        );
        offset = await api(
          "file.chunk",
          { ID: key, Offset: offset, Data: base64(data) },
          signal,
        );
        report(offset, blob.size);
      }
      // Ask before overwriting. The version hash also protects text edits.
      const parent = path.slice(0, path.lastIndexOf("/")) || "/";
      const dest = await api(
        "file.list",
        { HostID: host, Path: parent },
        signal,
      );
      const exists = dest.Entries.some((e) => e.Path === path);
      if (
        exists &&
        !version &&
        !(await dialog(
          t("覆盖文件", "Replace file") + " · " + path,
          [],
          {},
          t("覆盖", "Replace"),
        ))
      )
        throw Error(t("已取消", "Cancelled"));
      await api(
        "file.commit",
        { ID: key, Replace: exists || !!version },
        signal,
      );
      done = true;
    } finally {
      if (!done) await api("file.cancel", { ID: key }).catch(() => {});
    }
  }
  async function receive(host, entry, signal, chunk, report) {
    const key = await api(
      "file.open",
      { HostID: host, Path: entry.Path },
      signal,
    );
    try {
      let offset = 0;
      while (true) {
        const part = await api(
          "file.read",
          { ID: key, Offset: offset },
          signal,
        );
        const b = bytes(part.Data);
        if (b.length) await chunk(b, offset);
        offset = part.Next;
        report(offset, entry.Size);
        if (part.Ended) break;
      }
    } finally {
      await api("file.cancel", { ID: key }).catch(() => {});
    }
  }
  async function copy(source, entry, target, dir, signal, report) {
    if (entry.Link) throw Error(t("跳过符号链接", "Symbolic link skipped"));
    const path = join(dir, entry.Name);
    if (entry.Directory) {
      await api("file.mkdir", { HostID: target, Path: path }, signal);
      const children = await api(
        "file.list",
        { HostID: source, Path: entry.Path },
        signal,
      );
      for (const child of children.Entries)
        await copy(source, child, target, path, signal, report);
      return;
    }
    const existing = (
      await api("file.list", { HostID: target, Path: dir }, signal)
    ).Entries.some((x) => x.Name === entry.Name);
    if (
      existing &&
      !(await dialog(
        t("覆盖文件", "Replace file") + " · " + path,
        [],
        {},
        t("覆盖", "Replace"),
      ))
    )
      return;
    const key = await api(
      "file.upload",
      { HostID: target, Path: path },
      signal,
    );
    try {
      await receive(
        source,
        entry,
        signal,
        (b, offset) =>
          api(
            "file.chunk",
            { ID: key, Offset: offset, Data: base64(b) },
            signal,
          ),
        report,
      );
      await api("file.commit", { ID: key, Replace: existing }, signal);
    } finally {
      await api("file.cancel", { ID: key }).catch(() => {});
    }
  }
  async function pane(key, initial) {
    const p = { host: key, path: initial || "." };
    panes.push(p);
    const wrap = el("section", undefined, "rw-filepane"),
      toolbar = el("div", undefined, "rw-tools"),
      pathBox = input(t("目录", "Directory"), p.path),
      list = el("div", undefined, "rw-list"),
      filter = input(t("筛选文件", "Filter files"));
    panels.append(wrap);
    wrap.append(toolbar, pathBox, filter, list);
    const hostSelect = select(
      ui.hostOptions().filter((x) => x[0]),
      key,
      async (v) => {
        p.host = v;
        p.path = ".";
        await load();
      },
    );
    let entries = [];
    async function load() {
      const h = p.host,
        v = p.path;
      const d = await api("file.list", { HostID: h, Path: v });
      if (!active() || h !== p.host || v !== p.path) return;
      p.path = d.Path;
      pathBox.value = d.Path;
      entries = d.Entries;
      draw();
    }
    p.load = load;
    async function addFiles(files) {
      const target = p.host,
        dir = p.path;
      for (const f of files) {
        const rel = f.webkitRelativePath || f.name;
        if (rel.includes("/"))
          await api("file.mkdir", {
            HostID: target,
            Path: join(dir, rel.slice(0, rel.lastIndexOf("/"))),
          });
        await transfer(rel, (signal, report) =>
          upload(target, join(dir, rel), f, signal, report),
        );
      }
      await load();
    }
    function picker(directory) {
      const field = el("input");
      field.type = "file";
      field.multiple = true;
      field.webkitdirectory = directory;
      field.onchange = ui.handle(() => addFiles(field.files));
      field.click();
    }
    toolbar.append(
      hostSelect,
      button(t("上一级", "Parent"), async () => {
        p.path = join(p.path, "..");
        await load();
      }),
      button(t("新建目录", "New folder"), async () => {
        const v = await dialog(t("新建目录", "New folder"), [
          ["name", t("名称", "Name")],
        ]);
        if (v?.name) {
          await api("file.mkdir", {
            HostID: p.host,
            Path: join(p.path, v.name),
          });
          await load();
        }
      }),
      button(t("上传", "Upload"), () => picker(false)),
      button(t("上传目录", "Upload folder"), () => picker(true)),
    );
    wrap.ondragover = (e) => e.preventDefault();
    wrap.ondrop = ui.handle(async (e) => {
      e.preventDefault();
      const getEntry = (item) => item.webkitGetAsEntry?.();
      const items = [...e.dataTransfer.items].map(getEntry).filter(Boolean);
      if (!items.length) {
        await addFiles([...e.dataTransfer.files]);
        return;
      }
      const target = p.host,
        dir = p.path;
      async function visit(entry, parent) {
        const dest = join(parent, entry.name);
        if (entry.isFile) {
          const f = await new Promise((ok, fail) => entry.file(ok, fail));
          await transfer(entry.name, (signal, report) =>
            upload(target, dest, f, signal, report),
          );
          return;
        }
        await api("file.mkdir", { HostID: target, Path: dest });
        const reader = entry.createReader();
        for (;;) {
          const group = await new Promise((ok, fail) =>
            reader.readEntries(ok, fail),
          );
          if (!group.length) break;
          for (const child of group) await visit(child, dest);
        }
      }
      for (const entry of items) await visit(entry, dir);
      await load();
    });
    filter.oninput = draw;
    pathBox.onkeydown = ui.handle(async (e) => {
      if (e.key === "Enter") {
        p.path = pathBox.value;
        await load();
      }
    });
    function draw() {
      list.replaceChildren();
      for (const entry of entries.filter((e) =>
        e.Name.toLowerCase().includes(filter.value.toLowerCase()),
      )) {
        const row = el("div", undefined, "rw-panel"),
          bar = el("div", undefined, "rw-row");
        row.append(bar);
        list.append(row);
        bar.append(
          button(
            entry.Name,
            async () => {
              if (entry.Directory) {
                p.path = entry.Path;
                await load();
                return;
              }
              const h = p.host,
                data = await api("file.text", { HostID: h, Path: entry.Path });
              const v = await dialog(
                entry.Name,
                [["text", t("文本", "Text"), "area"]],
                {
                  text: new TextDecoder("utf-8", { fatal: true }).decode(
                    bytes(data.Data),
                  ),
                },
              );
              if (v) {
                await transfer(entry.Name, (signal, report) =>
                  upload(
                    h,
                    entry.Path,
                    new Blob([v.text]),
                    signal,
                    report,
                    data.Version,
                  ),
                );
                await load();
              }
            },
            "rw-tab",
          ),
          el(
            "small",
            entry.Directory ? t("目录", "Folder") : String(entry.Size) + " B",
            "rw-dim",
          ),
        );
        const actions = el("div", undefined, "rw-tools");
        row.append(actions);
        const h = p.host;
        actions.append(
          button(t("下载", "Download"), () => {
            const a = el("a");
            a.href =
              "/remote/download?" +
              new URLSearchParams({
                host: h,
                path: entry.Path,
                directory: entry.Directory ? "1" : "0",
              });
            a.download = entry.Name + (entry.Directory ? ".zip" : "");
            a.click();
          }),
          button(t("复制到另一栏", "Copy across"), async () => {
            const other = panes.find((x) => x !== p);
            if (!other) throw Error(t("请打开双栏", "Open the second pane"));
            if (
              other.host === h &&
              (join(other.path, entry.Name) === entry.Path ||
                other.path.startsWith(entry.Path + "/"))
            )
              throw Error(
                t("请选择其他目标目录", "Choose another destination"),
              );
            await transfer(entry.Name, (s, r) =>
              copy(h, entry, other.host, other.path, s, r),
            );
            await other.load();
          }),
          button(t("重命名", "Rename"), async () => {
            const v = await dialog(entry.Name, [["name", t("名称", "Name")]], {
              name: entry.Name,
            });
            if (v?.name) {
              await api("file.move", {
                HostID: h,
                Path: entry.Path,
                To: join(p.path, v.name),
              });
              await load();
            }
          }),
          button(t("删除", "Delete"), async () => {
            if (
              await dialog(
                t("删除", "Delete") + " · " + entry.Name,
                [],
                {},
                t("删除", "Delete"),
              )
            ) {
              await api("file.delete", { HostID: h, Path: entry.Path });
              await load();
            }
          }),
        );
      }
    }
    await load();
  }
  tools.append(
    button(t("双栏", "Two panes"), async () => {
      if (panes.length < 2) await pane(hostID, ".");
    }),
  );
  const initial = state.filePath;
  state.filePath = "";
  await pane(hostID, initial);
}
