import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:tls";
import { test } from "node:test";

// The Android installation plan requires a trusted LAN certificate without changing the existing fallback.
test("the server presents the configured LAN certificate", { timeout: 10000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "remote-lan-cert-"));
  const key = join(dir, "server-key.pem");
  const cert = join(dir, "server.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-keyout", key, "-out", cert], { stdio: "ignore" });
  const port = await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (!address || typeof address === "string") return reject(new Error("No local port"));
      probe.close(() => resolve(address.port));
    });
  });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port, lanCertificate: cert, lanCertificateKey: key, tailscale: "/nonexistent" }));
  const child = spawn(process.execPath, ["src/main.ts"], { env: { ...process.env, INFINITARY_REMOTE_CONFIG: dir }, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => child.kill());
  let error = "";
  child.stderr.on("data", (data) => { error += data; });
  await new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (data) => { if (String(data).includes("local network:")) resolve(); });
    child.on("exit", () => reject(new Error(error || "server exited before listening")));
  });
  await new Promise<void>((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port, servername: "localhost", ca: readFileSync(cert) }, () => {
      assert.equal(socket.authorized, true);
      socket.end();
      resolve();
    });
    socket.on("error", reject);
  });
});

// Publishing intent: a fresh install must not open itself to the local network.
test("without a lan setting the server leaves the local network off", { timeout: 10000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "remote-lan-off-"));
  writeFileSync(join(dir, "config.json"), JSON.stringify({ port: 0, tailscale: "/nonexistent", command: "/nonexistent" }));
  const child = spawn(process.execPath, ["src/main.ts"], { env: { ...process.env, INFINITARY_REMOTE_CONFIG: dir }, stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => child.kill());
  const line = await new Promise<string>((resolve, reject) => {
    let heard = "";
    child.stdout.on("data", (data) => {
      heard += data;
      const found = /local network: .*/.exec(heard);
      if (found) resolve(found[0]);
    });
    child.on("exit", () => reject(new Error("server exited before listening")));
  });
  assert.match(line, /^local network: off/);
});
