(() => {
  let timer,
    polling = false;
  async function sync() {
    clearTimeout(timer);
    const nav = document.querySelector("[data-remote-update-nav]");
    const panel = document.querySelector("[data-remote-update-progress]");
    let busy = false;
    if (polling || document.hidden || (!nav && !panel)) return;
    polling = true;
    try {
      const response = await fetch("/settings/updates/status", {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (!response.ok) return;
      const data = await response.json(),
        prep = data.preparation || {};
      busy = ["queued", "downloading", "verifying"].includes(prep.phase);
      const ready = data.operation?.phase === "prepared",
        zh = !document.documentElement.lang.startsWith("en");
      const text = ready
        ? zh
          ? "更新已就绪"
          : "Update ready"
        : busy
          ? zh
            ? "准备更新"
            : "Preparing update"
          : zh
            ? "有可用更新"
            : "Update available";
      const percent =
        prep.total > 0
          ? Math.min(100, Math.floor((prep.received * 100) / prep.total))
          : null;
      if (nav) {
        nav.hidden =
          !data.can_check ||
          (!ready && !busy && data.check_status !== "available");
        nav.lastElementChild.textContent =
          text + (busy && percent !== null ? " " + percent + "%" : "");
      }
      if (panel) {
        if (!busy) {
          location.reload();
          return;
        }
        const progress = panel.querySelector("progress");
        if (percent !== null) {
          progress.max = 100;
          progress.value = percent;
        } else {
          progress.removeAttribute("value");
        }
      }
    } catch {
    } finally {
      polling = false;
      timer = setTimeout(sync, busy || panel ? 1500 : 90000);
    }
  }
  document.addEventListener("visibilitychange", sync);
  document.addEventListener(
    "submit",
    (e) => {
      if (e.target.action?.endsWith("/settings/updates/prepare"))
        setTimeout(sync, 500);
    },
    true,
  );
  sync();
})();
