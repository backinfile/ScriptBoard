window.ScriptBoardFullscreen = function (workbench, pane, button, cleanups) {
  if (!button) return { toggle() {}, exit() {} };
  let overlay = null, disposed = false;
  const active = () => overlay?.open || document.fullscreenElement === workbench;
  function sync() {
    const expanded = active();
    const wasExpanded = button.getAttribute("aria-pressed") === "true";
    const label = expanded ? button.dataset.exitLabel : button.dataset.enterLabel;
    workbench.toggleAttribute("data-fullscreen-active", expanded);
    button.setAttribute("aria-pressed", String(Boolean(expanded)));
    if (button.dataset.fullscreenText !== undefined) button.textContent = label;
    button.setAttribute("aria-label", label);
    button.title = label;
    if (wasExpanded && !expanded && !pane.hidden && !disposed) button.focus({ preventScroll: true });
  }
  function restoreOverlay() {
    overlay.before(workbench);
    overlay.remove();
    overlay = null;
    sync();
  }
  function exit() {
    if (overlay) {
      overlay.removeEventListener("close", restoreOverlay);
      overlay.close();
      restoreOverlay();
    }
    if (document.fullscreenElement === workbench) document.exitFullscreen().catch(() => {});
  }
  async function toggle() {
    if (active()) { exit(); return; }
    if (document.fullscreenEnabled && typeof workbench.requestFullscreen === "function") {
      button.disabled = true;
      try {
        await workbench.requestFullscreen();
        if (pane.hidden || disposed) exit();
        else sync();
        return;
      } catch {
        // Embedded monitors may need a viewport dialog instead of browser fullscreen.
      } finally {
        button.disabled = false;
        if (active() && !pane.hidden && !disposed) button.focus({ preventScroll: true });
      }
    }
    if (pane.hidden || disposed || !workbench.isConnected) return;
    overlay = document.createElement("dialog");
    overlay.className = "workspace-fullscreen-dialog";
    overlay.setAttribute("aria-label", button.dataset.enterLabel);
    overlay.addEventListener("close", restoreOverlay, { once: true });
    workbench.before(overlay);
    overlay.append(workbench);
    overlay.showModal();
    sync();
    button.focus({ preventScroll: true });
  }
  document.addEventListener("fullscreenchange", sync);
  sync();
  cleanups.push(() => {
    disposed = true;
    document.removeEventListener("fullscreenchange", sync);
    exit();
  });
  return { toggle, exit };
};
