import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { getRequestListener } from "@hono/node-server";
import { sampleState } from "../sample.ts";
import { setUp } from "../support/app.ts";
import { withTrustedPreview } from "../support/preview-browser.ts";
import { more } from "../support/phone.ts";

const pdf = fileURLToPath(new URL("../fixtures/report.pdf", import.meta.url));

// User report: "I cant attach files only photo on phone".
// HTTPS, since the server takes a message only from its own https origin.
test("at a phone's width a PDF is attached, shown by name, and sent to the first mate", { timeout: 30000 }, async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "web-attach-"));
  const { app, inputs, write } = setUp(undefined, fixture.path);
  await withTrustedPreview(async ({ certFile, keyFile, browser }) => {
    await using server = createServer({ cert: readFileSync(certFile), key: readFileSync(keyFile) }, getRequestListener(app.fetch));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const page = browser.pages()[0]!;
    try {
      // The live stream draws the conversation on its own clock and may overwrite the read asked for below.
      await page.addInitScript(() => Object.assign(window, { EventSource: class { addEventListener() {} } }));
      await page.goto(`https://127.0.0.1:${(server.address() as AddressInfo).port}/`);
      await page.locator("#axr-talk-rounds .talk-round").first().waitFor({ state: "attached" });
      await more(page);
      await page.locator("#axr-talk-open").click();
      await page.locator("#axr-sheet .round-block").first().waitFor();
      const picking = page.waitForEvent("filechooser");
      await page.locator("#axr-message").getByRole("button", { name: "Attach photos or files" }).click();
      const picker = await picking;
      assert.equal(await picker.element().getAttribute("accept"), null);
      await picker.setFiles(pdf);
      const chip = page.getByRole("button", { name: "Remove report.pdf" });
      await chip.waitFor();
      assert.match((await chip.textContent())!, /report\.pdf\d+ KB/);

      // The server shares one conversation read between requests, so the send's own read must end before the Mac's round appears.
      const read = page.waitForResponse("**/talk/fragment");
      await page.locator("#axr-message .send").click();
      await chip.waitFor({ state: "detached" });
      const message = inputs().find((one) => one.channel === "inf:converse");
      assert.equal(message!.channel, "inf:converse");
      assert.deepEqual((message!.values[0] as { attachedFiles: unknown }).attachedFiles, [
        { name: "report.pdf", data: readFileSync(pdf).toString("base64") },
      ]);

      const pending = page.locator("#axr-talk-rounds .pending");
      assert.equal(await pending.locator(".you").textContent(), "report.pdf");
      await (await read).finished();
      // The Mac records a message of files alone with no words of its own.
      write({ ...sampleState(), lastTurn: { askId: "ask-files", you: "[attached report.pdf]", words: "", reply: null } });
      await page.evaluate(() => dispatchEvent(new Event("online")));
      await pending.waitFor({ state: "detached" });
    } finally {
      await page.close();
      server.closeAllConnections();
    }
  });
});
