const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");

const monitorURL = "http://topology.test/monitor/kubernetes?view=topology";
const asset = name => path.resolve(__dirname, "../../internal/web/ui/assets", name);
const markup = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1">
<style>*{box-sizing:border-box}[hidden]{display:none!important}main{margin:10vh auto;width:90%}</style></head><body>
<main data-kubernetes-connection="fixture" data-kubernetes-view="topology" data-kubernetes-topology-mode="resources">
  <div class="kubernetes-workbench" data-kubernetes-workbench>
    <div class="kubernetes-ledger">
      <nav class="kubernetes-resource-navigation"><a href="#list">List</a></nav>
      <section class="kubernetes-topology-pane" data-kubernetes-topology-pane>
        <span data-kubernetes-topology-message hidden></span>
        <div class="kubernetes-canvas" data-kubernetes-canvas><div class="kubernetes-scene" data-kubernetes-scene></div></div>
        <div class="kubernetes-topology-footer">
          <span data-kubernetes-legend-route></span><span data-kubernetes-legend-placement></span>
          <div class="kubernetes-canvas-tools">
            <button type="button" data-kubernetes-zoom="in">Zoom in</button>
            <button type="button" data-kubernetes-zoom="fit">Fit topology</button>
            <output data-kubernetes-zoom-value></output>
            <button type="button" data-kubernetes-fullscreen data-enter-label="Full screen" data-exit-label="Exit full screen" aria-label="Full screen"></button>
          </div>
        </div>
      </section>
    </div>
  </div>
</main></body></html>`;
const topology = { Topology: {
  Pods: [{ Name: "edge-api", Namespace: "default", Status: "ready", Phase: "Running", Ready: "1/1", Node: "edge-worker" }],
} };

async function openGraph(page, fullscreen = true) {
  await page.route("http://topology.test/**", route => {
    if (new URL(route.request().url()).pathname.endsWith("/data")) return route.fulfill({ json: topology });
    return route.fulfill({
      contentType: "text/html",
      headers: fullscreen ? {} : { "Permissions-Policy": "fullscreen=()" },
      body: markup,
    });
  });
  await page.goto(monitorURL);
  await page.addStyleTag({ path: asset("kubernetes-monitor.css") });
  await page.addScriptTag({ path: asset("fullscreen.js") });
  await page.addScriptTag({ path: asset("kubernetes-topology.js") });
  await page.evaluate(() => {
    const root = document.querySelector("main");
    window.selectedResource = "";
    const workbench = window.ScriptBoardKubernetesWorkbench(root, {
      renderIcons() {},
      openWorkload() {},
      showResource(name) { window.selectedResource = name; },
      closeDetails() {},
      cleanups: [],
      locale: "en-US",
    });
    root.querySelector("nav a").addEventListener("click", event => {
      event.preventDefault();
      root.dataset.kubernetesView = "list";
      workbench.update();
    });
  });
  await page.locator(".kubernetes-graph-node").waitFor();
}

const nodeSelector = '.kubernetes-graph-node[data-kubernetes-resource="pod:default/edge-api"]';
const canvasSelector = "[data-kubernetes-canvas]";
const fullscreenSelector = "[data-kubernetes-fullscreen]";

async function camera(page) {
  return page.locator(canvasSelector).evaluate(async canvas => {
    // Fullscreen resizes the canvas before ResizeObserver recenters its transform.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const matrix = new DOMMatrix(getComputedStyle(canvas.firstElementChild).transform);
    return {
      x: matrix.e, y: matrix.f, zoom: matrix.a,
      centerX: (canvas.clientWidth / 2 - matrix.e) / matrix.a,
      centerY: (canvas.clientHeight / 2 - matrix.f) / matrix.a,
    };
  });
}

async function dragFromNode(page, destination) {
  const node = await page.locator(nodeSelector).boundingBox();
  const start = { x: node.x + node.width / 2, y: node.y + node.height / 2 };
  const end = destination(start);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 5 });
  await page.mouse.up();
}

function assertNear(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 2, `expected ${actual} to be near ${expected}`);
}

async function desktop(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await openGraph(page);
  const initial = await camera(page);
  await dragFromNode(page, start => ({ x: start.x - 90, y: start.y + 42 }));
  const moved = await camera(page);
  assertNear(moved.x, initial.x - 90);
  assertNear(moved.y, initial.y + 42);
  assert.equal(await page.evaluate(() => window.selectedResource), "", "dragging over a node should not open its details");

  const canvas = await page.locator(canvasSelector).boundingBox();
  await dragFromNode(page, start => ({ x: start.x, y: canvas.y + canvas.height + 20 }));
  assert.equal(await page.locator(".kubernetes-canvas.is-panning").count(), 0, "releasing outside the canvas must end the drag");
  const afterDrop = await camera(page);
  await page.mouse.move(canvas.x + 10, canvas.y + 10);
  assert.deepEqual(await camera(page), afterDrop);
  await page.getByRole("button", { name: "Fit topology" }).click();

  const beforeClick = await camera(page);
  await dragFromNode(page, start => ({ x: start.x + 2, y: start.y + 1 }));
  await page.waitForFunction(() => window.selectedResource === "edge-api");
  assert.deepEqual(await camera(page), beforeClick);

  await page.getByRole("button", { name: "Zoom in" }).click();
  const manual = await camera(page);
  const toggle = page.locator(fullscreenSelector);
  await toggle.click();
  await page.waitForFunction(() => document.fullscreenElement?.hasAttribute("data-kubernetes-workbench") &&
    document.querySelector("[data-kubernetes-fullscreen]").getAttribute("aria-label") === "Exit full screen");
  await page.waitForFunction(() => document.querySelector("[data-kubernetes-canvas]").clientHeight > innerHeight * 0.75);
  const expanded = await camera(page);
  assertNear(expanded.centerX, manual.centerX);
  assertNear(expanded.centerY, manual.centerY);
  assert.equal(expanded.zoom, manual.zoom);

  await dragFromNode(page, start => ({ x: start.x - 32, y: start.y + 21 }));
  const movedInFullscreen = await camera(page);
  assertNear(movedInFullscreen.x, expanded.x - 32);
  assertNear(movedInFullscreen.y, expanded.y + 21);
  await toggle.click();
  await page.waitForFunction(() => !document.fullscreenElement &&
    document.querySelector("[data-kubernetes-fullscreen]").getAttribute("aria-label") === "Full screen");
  const restored = await camera(page);
  assertNear(restored.x, manual.x - 32);
  assertNear(restored.y, manual.y + 21);
  assert.equal(restored.zoom, manual.zoom);
  assert.equal(await page.evaluate(() => window.selectedResource), "edge-api");
  await page.close();
}

async function touchAndEmbeddedFullscreen(browser) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await openGraph(page, false);
  assert.equal(await page.evaluate(() => document.fullscreenEnabled), false);
  const input = await page.context().newCDPSession(page);
  const card = await page.locator(nodeSelector).boundingBox();
  const point = { x: card.x + card.width / 2, y: card.y + card.height / 2 };
  const initial = await camera(page);
  await input.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  await input.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: point.x - 42, y: point.y + 28 }] });
  await input.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
  const moved = await camera(page);
  assertNear(moved.x, initial.x - 42);
  assertNear(moved.y, initial.y + 28);
  assert.equal(await page.locator(".kubernetes-canvas.is-panning").count(), 0);
  assert.equal(await page.evaluate(() => window.selectedResource), "");

  await page.locator(nodeSelector).tap();
  assert.equal(await page.evaluate(() => window.selectedResource), "edge-api");

  const toggle = page.locator(fullscreenSelector);
  await toggle.tap();
  const overlay = page.locator(".workspace-fullscreen-dialog");
  await overlay.and(page.locator(":modal")).waitFor();
  await page.waitForFunction(() => document.querySelector("[data-kubernetes-canvas]").clientHeight > innerHeight * 0.75);
  assert.equal(await toggle.getAttribute("aria-label"), "Exit full screen");
  await page.keyboard.press("Escape");
  await overlay.waitFor({ state: "detached" });
  assert.equal(await toggle.getAttribute("aria-label"), "Full screen");

  await toggle.tap();
  await overlay.waitFor();
  await page.getByRole("link", { name: "List" }).tap();
  await overlay.waitFor({ state: "detached" });
  assert.equal(await page.locator(canvasSelector).isVisible(), false);
  await page.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    await desktop(browser);
    await touchAndEmbeddedFullscreen(browser);
    console.log("PASS: Kubernetes canvas drag, touch cancellation, click, and fullscreen.");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
