import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { chromium } from "playwright";
import { setUp } from "../support/app.ts";

// User request: "make the input bigger on desktop, multi line, also make the panels and areas resizable".
// Sizes the captain drags to stay across reloads (brief constraint); the phone layout stays as it was.
test("on a desktop window the message box is roomy and multi-line, and dragged panel sizes survive a reload", { timeout: 60000 }, async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "web-panels-"));
  const { app } = setUp(undefined, fixture.path);
  await using server = createServer(getRequestListener(app.fetch));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1800, height: 967 }, colorScheme: "dark" });
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector("#axr-sheet")?.hasAttribute("open"));
    const size = (selector: string) => page.locator(selector).evaluate((node) => { const r = node.getBoundingClientRect(); return { w: r.width, h: r.height, x: r.x, y: r.y }; });
    const drag = async (name: string, dx: number, dy: number) => {
      const handle = await size(`[data-split=${name}]`);
      const [x, y] = [handle.x + handle.w / 2, handle.y + handle.h / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx / 2, y + dy / 2);
      await page.mouse.move(x + dx, y + dy);
      await page.mouse.up();
    };

    const field = page.locator("#axr-message textarea");
    assert.ok((await size("#axr-message textarea")).h >= 90, "the field starts four lines tall");
    await field.fill("one\ntwo\nthree\nfour\nfive\nsix\nseven\neight");
    assert.ok((await size("#axr-message textarea")).h > 150, "more lines make it taller");
    await field.fill("");

    const before = { rail: (await size("#axr-list")).w, list: (await size("#axr-list")).h, field: (await size("#axr-message textarea")).h, dock: (await size("#axr-sheet")).w };
    await drag("rail", 100, 0);
    await drag("lists", 0, 120);
    const grown = (await size("#axr-list")).h;
    assert.ok(grown > before.list + 100, `cards panel ${before.list} -> ${grown}`);
    await drag("msg", 0, -80);
    await drag("dock", -120, 0);
    const after = { rail: (await size("#axr-list")).w, list: (await size("#axr-list")).h, field: (await size("#axr-message textarea")).h, dock: (await size("#axr-sheet")).w };
    assert.ok(Math.abs(after.rail - before.rail - 100) <= 2, `rail ${before.rail} -> ${after.rail}`);
    assert.ok(Math.abs(after.field - before.field - 80) <= 2, `field ${before.field} -> ${after.field}`);
    assert.ok(Math.abs(after.dock - before.dock - 120) <= 2, `dock ${before.dock} -> ${after.dock}`);

    await page.reload();
    await page.waitForFunction(() => document.querySelector("#axr-sheet")?.hasAttribute("open"));
    const kept = { rail: (await size("#axr-list")).w, list: (await size("#axr-list")).h, field: (await size("#axr-message textarea")).h, dock: (await size("#axr-sheet")).w };
    assert.deepEqual(kept, after, "the dragged sizes are back after a reload");

    await page.locator("[data-split=rail]").focus();
    await page.keyboard.press("Home");
    assert.ok(Math.abs((await size("#axr-list")).w - before.rail) <= 2, "Home puts the rail back");
  } finally { await browser.close(); }
});
