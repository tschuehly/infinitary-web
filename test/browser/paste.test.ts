import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { getRequestListener } from "@hono/node-server";
import { chromium } from "playwright";
import { setUp } from "../support/app.ts";

const picture = fileURLToPath(new URL("../fixtures/pasted.png", import.meta.url));

// User report: "Also copy past image doesnt work" (pasting a picture into the message box).
test("pasting a picture into the message field attaches it as a chip, as the attach button does", { timeout: 30000 }, async (t) => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "web-paste-"));
  const { app } = setUp(undefined, fixture.path);
  const server = createServer(getRequestListener(app.fetch));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    server.closeAllConnections();
    server.close();
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  await page.locator("#axr-talk-rounds .talk-round").first().waitFor({ state: "attached" });

  await page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": new Blob([bytes], { type: "image/png" }) })]);
  }, readFileSync(picture).toString("base64"));
  const field = page.locator("#axr-message textarea");
  await field.focus();
  await page.keyboard.press("ControlOrMeta+V");

  await page.locator("#axr-message .chips button").first().waitFor({ timeout: 5000 });
  assert.equal(await page.locator("#axr-message .chips button").count(), 1);
  assert.equal(await field.inputValue(), "");
});
