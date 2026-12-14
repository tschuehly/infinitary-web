import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { chromium } from "playwright";
import { setUp } from "../support/app.ts";

// User report: "infinitary.tschuehly.de says this app is not installable". Cloudflare Access
// answers every request without its CF_Authorization cookie with a redirect to its sign-in page,
// so the browser must send that cookie with the manifest request too.
// Installability is a Chromium check; CHROMIUM_EXECUTABLE may name another Chromium, such as Brave.
test("behind Cloudflare Access the manifest is fetched with the Access cookie and the page is installable", { timeout: 60000 }, async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "web-browser-fixture-"));
  const { app } = setUp(undefined, fixture.path);
  const listener = getRequestListener(app.fetch);
  const manifestCookies: boolean[] = [];
  await using edge = createServer((request, response) => {
    const signedIn = /(^|;\s*)CF_Authorization=/.test(request.headers.cookie ?? "");
    if (request.url === "/manifest.webmanifest") manifestCookies.push(signedIn);
    if (signedIn) return void listener(request, response);
    response.writeHead(302, { location: "https://team.cloudflareaccess.com/cdn-cgi/access/login" }).end();
  });
  await new Promise<void>((resolve) => edge.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(edge.address() as { port: number }).port}/`;
  using profile = mkdtempDisposableSync(join(tmpdir(), "web-browser-profile-"));
  // A persistent profile, because Chromium never offers to install from an incognito one.
  const context = await chromium.launchPersistentContext(profile.path, { executablePath: process.env.CHROMIUM_EXECUTABLE || undefined });
  try {
    await context.addCookies([{ name: "CF_Authorization", value: "signed-in", url }]);
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await page.goto(url);
    const manifest = await cdp.send("Page.getAppManifest") as { url: string; data?: string };
    const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
    console.log(`manifest request carried the cookie: ${manifestCookies.join(", ")}; installability errors: ${JSON.stringify(installabilityErrors.map((error) => error.errorId))}`);
    assert.ok(manifestCookies.length > 0, "the page asked for no manifest");
    assert.deepEqual([...new Set(manifestCookies)], [true]);
    assert.equal(JSON.parse(manifest.data ?? "{}").display, "standalone");
    assert.deepEqual(installabilityErrors, []);
  } finally {
    await context.close();
    edge.closeAllConnections();
  }
});
