import assert from "node:assert/strict";
import { existsSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { firefox } from "playwright";
import { sampleState } from "../sample.ts";
import { setUp } from "../support/app.ts";
import { previewFirefoxPrefs, withTrustedPreview } from "../support/preview-browser.ts";

// The private live-preview task needs genuine HTTPS trust without system trust changes.
test("only the disposable Firefox profile trusts the preview, and hostname checks stay enabled", { timeout: 30000 }, async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "remote-browser-fixture-"));
  const { app } = setUp(undefined, fixture.path);
  let trustFolder: string | undefined;
  await withTrustedPreview(async ({ certFile, keyFile, browser }) => {
    trustFolder = dirname(certFile);
    await using server = createServer({ cert: readFileSync(certFile), key: readFileSync(keyFile) }, getRequestListener(app.fetch));
    const port = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (!address || typeof address === "string") return reject(new Error("No preview port"));
        resolve(address.port);
      });
    });
    const url = `https://127.0.0.1:${port}/`;
    const page = browser.pages()[0]!;
    try {
      const fresh = await firefox.launch({ firefoxUserPrefs: previewFirefoxPrefs });
      try {
        const otherPage = await fresh.newPage({ ignoreHTTPSErrors: false });
        await assert.rejects(otherPage.goto(url), /SEC_ERROR_UNKNOWN_ISSUER/);
        console.log("Fresh profile: SEC_ERROR_UNKNOWN_ISSUER");
      } finally {
        await fresh.close();
      }
      const response = await page.goto(url);
      assert.equal(response?.status(), 200);
      const details = await response?.securityDetails();
      assert.equal(details?.issuer, "Disposable Remote Test CA");
      assert.equal(details?.subjectName, "127.0.0.1");
      const title = sampleState().cards[0]!.title;
      const heading = page.locator("#axr-stage .card").getByText(title, { exact: true });
      await heading.waitFor({ state: "visible" });
      assert.equal(await page.evaluate(() => window.isSecureContext), true);
      console.log(`Trusted profile: HTTP ${response?.status()}, ${details?.protocol}, issuer ${details?.issuer}, visible card: ${await heading.innerText()}`);
      await assert.rejects(page.goto(`https://localhost:${port}/`), /SSL_ERROR_BAD_CERT_DOMAIN/);
      console.log("Wrong hostname: SSL_ERROR_BAD_CERT_DOMAIN");
    } finally {
      await page.close();
      server.closeAllConnections();
    }
  });
  assert.ok(trustFolder);
  assert.equal(existsSync(trustFolder), false);
  console.log("Trust profile and certificate directory: removed");
});

// A failed preview check must not leave its local CA, leaf key or browser profile behind.
test("disposes its trust directory even when a preview fails", { timeout: 30000 }, async () => {
  const failure = new Error("Preview check failed");
  let trustFolder: string | undefined;
  await assert.rejects(withTrustedPreview(async ({ certFile }) => {
    trustFolder = dirname(certFile);
    throw failure;
  }), failure);
  assert.ok(trustFolder);
  assert.equal(existsSync(trustFolder), false);
});
