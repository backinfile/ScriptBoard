export async function fileBrowser(ui, hostID, generation) {
  const { t, el, button, input, select, api, dialog, state, message } = ui;
  const panels = el("div", undefined, "rw-files"),
    queue = el("div", undefined, "rw-list"),
    tools = el("div", undefined, "rw-tools");
  ui.content.append(tools, panels, queue);
  const panes = [];
  const active = () => state.generation === generation && state.alive;
  const join = (a, b) => a.replace(/\/$/, "") + "/" + b;
  const bytes = (s) => Uint8Array.from(atob(s || ""), (c) => c.charCodeAt(0));
  async function refreshDirectory(host, path) {
    if (!active()) return;
    await Promise.all(
      panes
        .filter((p) => p.host === host && p.path === path)
        .map((p) => p.load()),
    );
  }
  async function transfer(title, host, dir, work) {
    const line = el("div", undefined, "rw-row"),
      label = el("span", title);
    queue.prepend(line);
    async function run() {
      const progress = el("progress"),
        controller = new AbortController();
      line.replaceChildren(
        label,
        progress,
        button(t("取消", "Cancel"), () => controller.abort()),
      );
      try {
        await work(controller.signal, (n, total) => {
          if (total) progress.max = total;
          progress.value = n;
        });
      } catch (e) {
        if (e.code === "commit_unknown") {
          line.replaceChildren(
            label,
            el("span", e.message),
            button(t("刷新目录", "Refresh directory"), () =>
              refreshDirectory(host, dir),
            ),
          );
          return;
        }
        line.replaceChildren(
          label,
          el(
            "span",
            e.name === "AbortError" ? t("已取消", "Cancelled") : e.message,
          ),
          button(t("重试", "Retry"), run),
        );
        return;
      }
      // Refresh separately: a list failure must never offer to repeat a committed write.
      line.replaceChildren(label, el("span", t("已完成", "Completed")));
      async function refresh() {
        try {
          await refreshDirectory(host, dir);
          line.replaceChildren(label, el("span", t("已完成", "Completed")));
        } catch (error) {
          line.replaceChildren(
            label,
            el("span", t("已完成", "Completed")),
            el("span", error.message),
            button(t("刷新目录", "Refresh directory"), refresh),
          );
        }
      }
      await refresh();
    }
    await run();
  }
  async function editFile(host, dir, entry) {
    const read = () => api("file.text", { HostID: host, Path: entry.Path });
    const decode = (data) => new TextDecoder("utf-8", { fatal: true }).decode(bytes(data.Data));
    let server = await read();
    if (!active()) return;
    let original = decode(server), form, saving;
    const url = location.href;
    const beforeLeave = async () => {
      if (saving) return saving.then(() => true, () => false);
      return form.elements.text.value === original ||
        window.confirm(t("放弃文件修改？", "Discard file changes?"));
    };
    const beforeUnload = (event) => {
      if (saving || form.elements.text.value !== original) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    try {
      // Keep the draft in the editor until the remote commit is acknowledged.
      const saved = await dialog(entry.Name, [
        ["current", t("服务器当前内容", "Current server text"), "area", { readOnly: true }],
        ["text", t("文本", "Text"), "area"],
      ], { text: original }, t("保存", "Save"), {
        configure(node) {
          if (form) return;
          form = node;
          form.elements.current.closest("label").hidden = true;
          ui.root.remoteFileEditor = { url, beforeLeave };
          window.addEventListener("beforeunload", beforeUnload);
        },
        async submit(draft) {
          form.elements.text.readOnly = true;
          saving = upload(host, entry.Path, new Blob([draft.text]), ui.abort.signal, () => {}, server.Version);
          try {
            await saving;
            original = draft.text;
          } catch (error) {
            if (error.code === "file_changed" || error.code === "commit_unknown") {
              server = await read();
              original = decode(server);
              form.elements.current.value = original;
              form.elements.current.closest("label").hidden = false;
            }
            throw error;
          } finally {
            form.elements.text.readOnly = false;
            saving = null;
          }
        },
      });
      if (saved && active()) {
        const line = el("div", undefined, "rw-row");
        line.append(el("span", entry.Name), el("span", t("已完成", "Completed")));
        queue.prepend(line);
        await refreshDirectory(host, dir);
      }
    } finally {
      if (ui.root.remoteFileEditor?.beforeLeave === beforeLeave) delete ui.root.remoteFileEditor;
      window.removeEventListener("beforeunload", beforeUnload);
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
      await sendBlob(key, blob, signal, report);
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
      await commit(key, exists || !!version, signal, host, path, blob);
      done = true;
    } finally {
      if (!done) await api("file.cancel", { ID: key }).catch(() => {});
    }
  }
  function sendBlob(key, blob, signal, report) {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const xhr = new XMLHttpRequest();
      const cancel = () => xhr.abort();
      xhr.open("POST", "/remote/upload/" + encodeURIComponent(key));
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      xhr.setRequestHeader("X-CSRF-Token", ui.root.dataset.csrf);
      xhr.responseType = "json";
      xhr.upload.onprogress = (e) => report(e.loaded, blob.size);
      xhr.onload = () =>
        xhr.status === 204
          ? resolve()
          : reject(
              Error(
                xhr.response?.error?.message ||
                  xhr.statusText ||
                  t("上传失败", "Upload failed"),
              ),
            );
      xhr.onerror = () =>
        reject(Error(t("上传连接中断", "Upload connection lost")));
      xhr.onabort = () => reject(new DOMException("Cancelled", "AbortError"));
      xhr.onloadend = () => signal.removeEventListener("abort", cancel);
      signal.addEventListener("abort", cancel, { once: true });
      xhr.send(blob);
    });
  }
  async function commit(key, replace, signal, host, path, blob) {
    signal.throwIfAborted();
    try {
      await api("file.commit", { ID: key, Replace: replace }, signal);
    } catch (e) {
      if (e.code && e.code !== "commit_unknown") throw e;
      // A lost reply can follow a successful rename. Verify a small file before offering another write.
      if (blob && blob.size <= 2 * 1024 * 1024) {
        try {
          const result = await api("file.text", { HostID: host, Path: path });
          const actual = bytes(result.Data),
            expected = new Uint8Array(await blob.arrayBuffer());
          if (
            actual.length === expected.length &&
            actual.every((v, i) => v === expected[i])
          )
            return;
        } catch {}
      }
      throw Object.assign(
        Error(
          t(
            "提交结果待确认，请检查目标文件",
            "Check the destination to confirm the result",
          ),
        ),
        { code: "commit_unknown" },
      );
    }
  }
  async function copyData(source, target, size, signal, report) {
    const res = await fetch("/remote/copy", {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": ui.root.dataset.csrf,
      },
      body: JSON.stringify({ Source: source, Target: target, Size: size }),
    });
    if (
      !res.ok ||
      !res.headers.get("content-type")?.includes("application/x-ndjson")
    )
      throw Error(res.statusText || t("复制失败", "Copy failed"));
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "",
      complete = false;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        pending += value;
        const lines = pending.split("\n");
        pending = lines.pop();
        for (const line of lines) {
          const status = JSON.parse(line);
          if (status.Error) throw Error(status.Error);
          report(status.Bytes, size);
          complete = status.Done;
        }
      }
      if (pending || !complete)
        throw Error(t("复制连接中断", "Copy connection lost"));
    } finally {
      await reader.cancel().catch(() => {});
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
      const read = await api(
        "file.open",
        { HostID: source, Path: entry.Path },
        signal,
      );
      try {
        await copyData(read, key, entry.Size, signal, report);
      } finally {
        await api("file.cancel", { ID: read }).catch(() => {});
      }
      await commit(key, existing, signal, target, path);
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
    let entries = [],
      revision = 0;
    async function load() {
      const current = ++revision,
        h = p.host,
        v = p.path;
      const d = await api("file.list", { HostID: h, Path: v });
      if (!active() || current !== revision || h !== p.host || v !== p.path)
        return;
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
        await transfer(rel, target, dir, (signal, report) =>
          upload(target, join(dir, rel), f, signal, report),
        );
      }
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
          await transfer(entry.name, target, dir, (signal, report) =>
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
      await refreshDirectory(target, dir);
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
                dir = p.path;
              await editFile(h, dir, entry);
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
            const target = other.host,
              dir = other.path;
            await transfer(entry.Name, target, dir, (s, r) =>
              copy(h, entry, target, dir, s, r),
            );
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
