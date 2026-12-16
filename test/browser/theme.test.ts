import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { firefox } from "playwright";
import { sampleState } from "../sample.ts";
import { setUp } from "../support/app.ts";

// User ask: "Create a light mode toggle for the web app" - switch dark and light, remembered on the device.
test("the theme button fits beside the phone tabs, switches dark and light and keeps the choice on reload", { timeout: 60000 }, async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "web-browser-fixture-"));
  const { app, write } = setUp(undefined, fixture.path);
  write(sampleState());
  await using server = createServer(getRequestListener(app.fetch));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const browser = await firefox.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 393, height: 851 }, colorScheme: "dark" });
    await page.goto(url);
    const read = () => page.evaluate(`({ theme: document.documentElement.dataset.theme, bg: getComputedStyle(document.body).backgroundColor, stored: localStorage.getItem("axr-theme") })`) as Promise<{ theme: string; bg: string; stored: string | null }>;
    const dark = await read();
    assert.deepEqual([dark.theme, dark.stored], ["dark", null]);
    // Phone overlap report: the tabs covered the card count and the toggle shared the conversation line.
    const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
    await page.locator("#axr-talk").waitFor();
    for (const width of [320, 360, 390]) {
      await page.setViewportSize({ width, height: 851 });
      const pager = await box("#axr-pager"), tabs = await box(".strip"), theme = await box("#axr-theme");
      assert.ok(pager.x + pager.width <= tabs.x, `the tabs clear both arrows and the count at ${width}px`);
      assert.ok(tabs.x + tabs.width <= theme.x && theme.x + theme.width <= width, `the toggle fits beside the tabs at ${width}px`);
      assert.ok(theme.y + theme.height <= (await box("#axr-talk")).y, `the toggle clears the conversation at ${width}px`);
      // Uneven phone icons: the old arrows looked smaller even in the same SVG box. Measure the drawings.
      const sizes = await page.locator(".pager svg, .strip svg, #axr-theme svg").evaluateAll((icons: SVGSVGElement[]) => icons.map(icon => {
        const { width, height } = icon.getBBox();
        return Math.max(width, height) * icon.getScreenCTM()!.a;
      }));
      assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 2, `icon spans at ${width}px: ${sizes.join(", ")}`);
      assert.equal(sizes.length, 8, "both arrows, five tabs and theme switch");
    }
    await page.click("#axr-theme");
    const light = await read();
    assert.deepEqual([light.theme, light.stored], ["light", "light"]);
    assert.notEqual(light.bg, dark.bg);
    await page.reload();
    assert.equal((await read()).theme, "light");
    await page.click("#axr-theme");
    await page.reload();
    assert.deepEqual([(await read()).theme], ["dark"]);
  } finally {
    await browser.close();
  }
});
