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
test("the theme button switches dark and light and the choice survives a reload", { timeout: 60000 }, async () => {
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
