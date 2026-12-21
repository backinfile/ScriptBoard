"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const origin = "https://scriptboard.test";
    const script = path.resolve(__dirname, "../../internal/web/ui/assets/app.js");
    await context.addInitScript(() => {
      window.notices = [];
      window.prompts = 0;
      window.Notification = class {
        static permission = "default";
        static async requestPermission() {
          window.prompts++;
          return this.permission = "granted";
        }
        constructor(title, { body }) { notices.push({ title, body }); }
      };
      window.EventSource = class extends EventTarget {
        static CLOSED = 2;
        constructor(url) { super(); window.stream = this; this.url = url; }
        close() { this.readyState = 2; }
      };
    });
    await context.route(origin + "/**", route => route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en-US"><body data-notification-user="one">
        <main data-browser-notifications hidden>
          <small data-notification-status></small>
          <input type="checkbox" data-notify="run">
          <input type="checkbox" data-notify="website">
        </main>
      </body></html>`,
    }));
    const open = async permission => {
      const page = await context.newPage();
      await page.goto(origin + "/settings/account");
      await page.evaluate(value => { Notification.permission = value; }, permission);
      await page.addScriptTag({ path: script });
      return page;
    };
    const run = '[data-notify="run"]';
    const first = await open("default");
    assert.equal(await first.evaluate(() => prompts), 0);
    await first.check(run);
    await first.waitForFunction(() => window.stream);
    assert.equal(await first.evaluate(() => prompts), 1);
    const second = await open("granted");
    assert(await second.isChecked(run));
    assert.equal(await second.evaluate(() => Boolean(window.stream)), false);

    // A transient disconnect keeps ownership. A permanently closed session releases it.
    await first.evaluate(() => { stream.readyState = 0; stream.onerror(); });
    assert(await first.isChecked(run));
    await first.evaluate(() => { stream.close(); stream.onerror(); });
    await second.waitForFunction(() => window.stream);
    await second.evaluate(() => {
      const send = (kind, state) => stream.onmessage({
        lastEventId: "7", data: JSON.stringify({ kind, state, name: "sample", id: "abc" }),
      });
      send("website", "down");
      send("run", "cancelled");
    });
    assert.deepEqual(await second.evaluate(() => notices), [{ title: "ScriptBoard · Run · Cancelled", body: "sample" }]);
    await second.uncheck(run);
    assert.equal(await second.evaluate(() => stream.readyState), 2);
    const denied = await open("denied");
    assert(await denied.isDisabled(run));
    assert.equal(await denied.evaluate(() => prompts), 0);
    process.stdout.write("Browser notification contract passed.\n");
  } finally {
    await browser.close();
  }
})().catch(error => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exitCode = 1;
});
