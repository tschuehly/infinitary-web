import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { chromium } from "playwright";
import { setUp } from "../support/app.ts";
import { downloadState, pdf, png } from "../support/downloads.ts";

// User request: download files on the phone without pressing a card choice or saving on the Mac.
test("tapping Download saves the PDF and card image on the phone and keeps the draft", { timeout: 30000 }, async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-phone-download-"));
  const { app, changes, write } = setUp(undefined, folder.path);
  write(downloadState());
  const browser = await chromium.launch();
  await using server = createServer(getRequestListener(app.fetch));
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const page = await browser.newPage({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    const draft = page.getByLabel("Reply to this card");
    await draft.fill("Use the second slide.");
    const links = page.getByRole("link", { name: /^Download / });
    assert.equal(await links.count(), 2);
    for (const [index, bytes] of [pdf, png].entries()) {
      const link = links.nth(index);
      const box = (await link.boundingBox())!;
      assert.ok(box.x >= 0 && box.x + box.width <= 360 && box.height >= 44);
      const [saved] = await Promise.all([page.waitForEvent("download"), link.tap()]);
      assert.equal(saved.suggestedFilename(), index === 0 ? "Résumé 2026.pdf" : "image-1.png");
      assert.deepEqual(readFileSync((await saved.path())!), bytes);
    }
    assert.equal(await draft.inputValue(), "Use the second slide.");
    assert.deepEqual(changes(), []);
  } finally {
    await browser.close();
    server.closeAllConnections();
  }
});
