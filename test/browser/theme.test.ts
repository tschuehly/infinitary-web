import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { chromium } from "playwright";
import { sampleState } from "../sample.ts";
import { setUp } from "../support/app.ts";
import { more } from "../support/phone.ts";

// User ask: "Create a light mode toggle for the web app" - switch dark and light, remembered on the device.
test("the phone's one bar and its More panel fit at 320 to 390px, the theme button switches dark and light and keeps the choice on reload", { timeout: 60000 }, async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "web-browser-fixture-"));
  const { app, write } = setUp(undefined, fixture.path);
  write(sampleState());
  await using server = createServer(getRequestListener(app.fetch));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 393, height: 851 }, colorScheme: "dark", isMobile: true, hasTouch: true });
    await page.goto(url);
    const read = () => page.evaluate(`({ theme: document.documentElement.dataset.theme, bg: getComputedStyle(document.body).backgroundColor, stored: localStorage.getItem("axr-theme") })`) as Promise<{ theme: string; bg: string; stored: string | null }>;
    const dark = await read();
    assert.deepEqual([dark.theme, dark.stored], ["dark", null]);
    // Phone overlap report: the bar's controls overlapped and the toggle shared the conversation line. Now one 44px row.
    const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
    await page.locator("#axr-talk").waitFor({ state: "attached" });
    for (const width of [320, 360, 390]) {
      await page.setViewportSize({ width, height: 851 });
      await more(page);
      const row = await page.locator("#axr-bar .barrow button:visible").evaluateAll((buttons) => buttons.filter((button) => !button.closest(".strip")).map((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return { name: button.getAttribute("aria-label") ?? button.id, x, y, width, height };
      }));
      assert.ok(row.length >= 5, `arrows, count, thread, put aside and More show: ${row.map((one) => one.name).join(", ")}`);
      for (const [at, one] of row.entries()) {
        assert.ok(one.width >= 44 && one.height >= 44 && one.x >= 0 && one.x + one.width <= width, `${one.name} is a 44px target inside the screen at ${width}px`);
        const next = row[at + 1];
        if (next) assert.ok(one.x + one.width <= next.x + 0.5, `${one.name} and ${next.name} do not overlap at ${width}px`);
      }
      const tabs = await box(".strip"), theme = await box("#axr-theme"), talk = await box("#axr-talk");
      assert.ok(tabs.x >= 0 && tabs.x + tabs.width <= width && theme.x + theme.width <= width && talk.x + talk.width <= width, `the panel stays inside ${width}px`);
      assert.ok(tabs.y + tabs.height <= talk.y && talk.y + talk.height <= theme.y, `tabs, Talk and the toggle stack without overlap at ${width}px`);
      // Uneven phone icons: the old arrows looked smaller even in the same SVG box. Measure the drawings.
      const sizes = await page.locator(".pager svg, .strip svg, #axr-theme svg").evaluateAll((icons: SVGSVGElement[]) => icons.map(icon => {
        const { width, height } = icon.getBBox();
        return Math.max(width, height) * icon.getScreenCTM()!.a;
      }));
      assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 2, `icon spans at ${width}px: ${sizes.join(", ")}`);
      assert.equal(sizes.length, 8, "both arrows, five tabs and theme switch");
      const boxes = await page.locator("#axr-bar svg.icon").evaluateAll((icons) => icons.filter((icon) => icon.getBoundingClientRect().width).map((icon) => icon.getBoundingClientRect().width));
      assert.ok(boxes.length >= 10 && boxes.every((size) => size === 18), `every symbol is drawn 18px wide: ${boxes.join(", ")}`);
      await page.keyboard.press("Escape");
      assert.equal(await page.locator("#axr-bar.more-open").count(), 0, "Escape closes More");
    }
    await more(page);
    await page.click("#axr-theme");
    const light = await read();
    assert.deepEqual([light.theme, light.stored], ["light", "light"]);
    assert.notEqual(light.bg, dark.bg);
    await page.reload();
    assert.equal((await read()).theme, "light");
    await more(page);
    await page.click("#axr-theme");
    await page.reload();
    assert.deepEqual([(await read()).theme], ["dark"]);
  } finally {
    await browser.close();
  }
});
