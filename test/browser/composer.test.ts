import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { chromium } from "playwright";
import { setUp } from "../support/app.ts";
import { more } from "../support/phone.ts";

// User request: "The photo button should be above the send button so the input is full width", capped at 6 lines.
test("on a phone the message field has the width beside one button column and stops growing at 6 lines", { timeout: 30000 }, async (t) => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "web-composer-"));
  const { app } = setUp(undefined, fixture.path);
  const server = createServer(getRequestListener(app.fetch));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    server.closeAllConnections();
    server.close();
  });
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  // The phone deck keeps the composer in Talk, immediately after the conversation.
  assert.equal(await page.locator("#axr-message").isVisible(), false);
  await more(page);
  await page.locator("#axr-talk-open").tap();
  await page.locator("#axr-sheet .round-block").first().waitFor();
  const field = page.locator("#axr-message textarea");
  const box = async (selector: string) => (await page.locator(`#axr-message ${selector}`).boundingBox())!;

  for (const words of ["", "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight"]) {
    await field.fill(words);
    const [input, attach, send] = [await box("textarea"), await box(".attach"), await box(".send")];
    assert.equal(attach.x, send.x);
    assert.ok(attach.y + attach.height <= send.y, "the attach button is above send");
    assert.ok(input.x + input.width <= send.x, "the field ends where the button column starts");
    // 360 px less one button column and its margins; with a button on each side it was 242 px.
    assert.ok(input.width >= 290, `field is ${input.width} px wide`);
  }
  const lines = await field.evaluate((node) => node.clientHeight / parseFloat(getComputedStyle(node).lineHeight));
  assert.equal(lines, 6);
});
