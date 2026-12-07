import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { networkInterfaces } from "node:os";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { test } from "node:test";

test("approved preview uses the stand-in and refuses card actions", async (t) => {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = (probe.address() as import("node:net").AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  const state = join(mkdtempSync(join(tmpdir(), "remote-preview-")), "state.json");
  const child = spawn(process.execPath, ["dev/server.ts"], { env: { ...process.env, PREVIEW_STATE: state, PREVIEW_PORT: String(port), PREVIEW_REVISION: "1" }, stdio: ["ignore", "ignore", "inherit", "ipc"] });
  t.after(() => child.kill());
  await once(child, "message");
  const base = `http://127.0.0.1:${port}`;
  const page = await fetch(base);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /TEST PREVIEW · read only/);
  assert.match(html, /Plan: a phone-sized web app for your cards/);
  assert.equal((await fetch(`${base}/api/card`, { method: "POST" })).status, 403);
  assert.equal(await (await fetch(`${base}/__preview/revision`)).text(), "1");
});

test("approved private preview refuses a LAN listener without HTTPS and a separate key", async (t) => {
  const lan = Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
    /^(en|eth|wl)/.test(name) ? (addresses ?? []).filter((address) => address.family === "IPv4") : [])[0];
  if (!lan) return t.skip("No wired or Wi-Fi IPv4 interface is available");
  const child = spawn(process.execPath, ["dev/server.ts"], {
    env: { ...process.env, PREVIEW_STATE: join(mkdtempSync(join(tmpdir(), "remote-preview-")), "state.json"), PREVIEW_LAN_ADDRESS: lan.address, PREVIEW_CERT: "", PREVIEW_CERT_KEY: "", PREVIEW_LAN_KEY_FILE: "" },
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const outcome = await Promise.race([once(child, "exit").then(([code]) => ({ kind: "exit" as const, code })), once(child, "message").then(() => ({ kind: "listening" as const }))]);
  if (outcome.kind === "listening") child.kill();
  assert.equal(outcome.kind, "exit");
  if (outcome.kind === "exit") assert.notEqual(outcome.code, 0);
});
