(() => {
  document.addEventListener(
    "click",
    (event) => {
      const link = event.target.closest?.("a[href]");
      if (
        !link ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        link.target ||
        link.hasAttribute("download")
      )
        return;
      const dest = new URL(link.href, location.href);
      // Load the document policy for xterm's generated styles when entering the workspace.
      if (
        dest.origin === location.origin &&
        dest.pathname.startsWith("/remote/") !==
          location.pathname.startsWith("/remote/")
      )
        event.stopImmediatePropagation();
    },
    true,
  );
  let current, dispose;
  async function mount() {
    const next = document.querySelector("[data-remote-workspace]");
    if (current === next) return;
    dispose?.();
    dispose = undefined;
    current = next;
    if (!next) return;
    try {
      const { mountWorkspace } = await import("/assets/remote/workspace.js");
      if (current === next) dispose = mountWorkspace(next);
    } catch (error) {
      next.querySelector(".rw-status").textContent = error.message;
    }
  }
  let fleet, refresh;
  function mountFleet() {
    const region = document.querySelector("[data-remote-fleet]");
    if (region === fleet) return;
    fleet = region;
    clearTimeout(refresh);
    if (!region) return;
    const error = region.parentElement.querySelector("[data-ssh-refresh-error]");
    async function update() {
      try {
        const response = await fetch("/remote/overview", {
          headers: { Accept: "application/json" },
        });
        if (!response.ok) throw Error(response.statusText);
        const nodes = await response.json();
        if (fleet !== region) return;
        const template = document.querySelector("template[data-ssh-card]");
        const count = document.querySelector("[data-fleet-count]");
        if (!template || !count) return;
        const zh = document.documentElement.lang.startsWith("zh");
        count.textContent = Number(count.dataset.managedCount) + nodes.length;
        const existing = new Map(
          Array.from(region.querySelectorAll("[data-ssh-node]"), (card) => [
            card.dataset.sshNode,
            card,
          ]),
        );
        for (const node of nodes) {
          const card =
            existing.get(node.ID) ||
            template.content.firstElementChild.cloneNode(true);
          existing.delete(node.ID);
          card.dataset.sshNode = node.ID;
          card.href = "/remote/monitor?host=" + encodeURIComponent(node.ID);
          card.querySelector("[data-name]").textContent = node.Name;
          const metric = node.Metric;
          const pending = !metric.Time;
          const severity = metric.Error
            ? "danger"
            : pending || node.Alert
              ? "warn"
              : "ok";
          const label = metric.Error
            ? zh
              ? "离线"
              : "Offline"
            : pending
              ? zh
                ? "等待采样"
                : "Awaiting sample"
              : node.Alert
                ? zh
                  ? "告警"
                  : "Alert"
                : zh
                  ? "在线"
                  : "Online";
          card.querySelector(".mdot").className = "mdot " + severity;
          const status = card.querySelector("[data-status]");
          status.className = "pill " + severity;
          status.textContent = label;
          for (const row of card.querySelectorAll("[data-metric]")) {
            const value = metric[row.dataset.metric];
            const valid = !pending && !metric.Error && Number.isFinite(value);
            row.querySelector("b").textContent = valid
              ? value.toFixed(1) + "%"
              : "—";
            row
              .querySelector(".track-fill")
              .setAttribute(
                "width",
                valid ? Math.max(0, Math.min(100, value)) : 0,
              );
          }
          card.querySelector("[data-diagnostic]").textContent =
            metric.Error || "";
          const time = card.querySelector("time");
          if (metric.Time) {
            const date = new Date(metric.Time * 1000);
            time.dateTime = date.toISOString();
            time.textContent = date.toLocaleString(
              document.documentElement.lang,
              {
                year: "numeric",
                month: "short",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              },
            );
          } else {
            time.removeAttribute("datetime");
            time.textContent = "";
          }
          if (!card.isConnected) region.append(card);
        }
        for (const card of existing.values()) card.remove();
        error.hidden = true;
      } catch {
        if (fleet === region) error.hidden = false;
      } finally {
        if (fleet === region)
          refresh = setTimeout(update, 15000);
      }
    }
    update();
  }
  new MutationObserver(mountFleet).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  mountFleet();
  new MutationObserver(mount).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  mount();
})();
