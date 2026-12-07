import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("approved phone preview gets a separate short-lived CA and IP certificate", () => {
  const parent = mkdtempSync(join(tmpdir(), "remote-cert-test-"));
  const output = execFileSync(process.execPath, ["dev/preview-certificate.ts"], {
    env: { ...process.env, PREVIEW_CERT_PARENT: parent, PREVIEW_LAN_ADDRESS: "192.168.1.25" }, encoding: "utf8",
  });
  const files = JSON.parse(output) as { folder: string; ca: string; cert: string; key: string; fingerprint: string };
  const ca = new X509Certificate(readFileSync(files.ca));
  const cert = new X509Certificate(readFileSync(files.cert));
  assert.equal(ca.ca, true);
  assert.equal(cert.ca, false);
  assert.equal(cert.checkIP("192.168.1.25"), "192.168.1.25");
  assert.equal(cert.checkIP("192.168.1.26"), undefined);
  assert.equal(cert.verify(ca.publicKey), true);
  assert.ok(Date.parse(cert.validTo) - Date.parse(cert.validFrom) <= 24 * 60 * 60 * 1000);
  assert.ok(Date.parse(ca.validTo) - Date.parse(ca.validFrom) <= 24 * 60 * 60 * 1000);
  assert.equal(statSync(files.folder).mode & 0o777, 0o700);
  assert.equal(statSync(files.key).mode & 0o077, 0);
  assert.match(files.fingerprint, /SHA256 Fingerprint=/i);
});
