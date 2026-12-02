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
    async function update() {
      try {
        const response = await fetch("/remote/overview", {
          headers: { Accept: "application/json" },
        });
        if (!response.ok) return;
        const nodes = await response.json();
        if (fleet !== region) return;
        region.replaceChildren();
        for (const node of nodes) {
          const link = document.createElement("a");
          link.className = "button";
          link.href = "/remote/monitor?host=" + encodeURIComponent(node.ID);
          link.textContent =
            node.Name +
            " · " +
            (node.Metric.Error ||
              node.Alert ||
              (node.Metric.Time
                ? "CPU " + node.Metric.CPU.toFixed(1) + "%"
                : "…"));
          region.append(link);
        }
      } finally {
        if (fleet === region)
          refresh = setTimeout(() => update().catch(() => {}), 15000);
      }
    }
    update().catch(() => {});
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
