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
import { downloadState, pdf, png } from "../support/downloads.ts";
import { more } from "../support/phone.ts";

// User request: long-press pictures instead of listing them for download, even when also attached.
test("the phone shows a touchable picture and only downloads the PDF, keeping the draft", { timeout: 30000 }, async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-phone-download-"));
  const { app, changes, write } = setUp(undefined, folder.path);
  const state = downloadState();
  const card = state.cards[0]!;
  const { sha256 } = card.pictures[0]!;
  const id = `${card.taskId}-${sha256.slice(0, 32)}`;
  const path = fileURLToPath(new URL("../fixtures/pasted.png", import.meta.url));
  card.files.push({ id, name: "First slide.png", bytes: png.length, sha256, path });
  state.filePaths[id] = path;
  write(state);
  const browser = await chromium.launch();
  await using server = createServer(getRequestListener(app.fetch));
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const page = await browser.newPage({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    const draft = page.getByLabel("Reply to this card");
    await page.locator("#axr-deck-thread").tap();
    await draft.fill("Use the second slide.");
    await page.locator(".thread-done").tap();
    const picture = page.getByRole("img", { name: "First slide" });
    assert.ok(await picture.evaluate((img) => img instanceof HTMLImageElement && img.naturalWidth > 0));
    await picture.tap({ trial: true });
    const link = page.getByRole("link", { name: /^Download / });
    assert.equal(await link.count(), 1);
    const box = (await link.boundingBox())!;
    assert.ok(box.x >= 0 && box.x + box.width <= 360 && box.height >= 44);
    const [saved] = await Promise.all([page.waitForEvent("download"), link.tap()]);
    assert.equal(saved.suggestedFilename(), "Résumé 2026.pdf");
    assert.deepEqual(readFileSync((await saved.path())!), pdf);
    await page.locator("#axr-deck-thread").tap();
    assert.equal(await draft.inputValue(), "Use the second slide.");
    assert.deepEqual(changes(), []);
  } finally {
    await browser.close();
    server.closeAllConnections();
  }
});
