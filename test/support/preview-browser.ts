import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firefox, type BrowserContext } from "playwright";

const caName = "Disposable Remote Test CA";

export const previewFirefoxPrefs = {
  "security.enterprise_roots.enabled": false,
  "security.certerrors.mitm.auto_enable_enterprise_roots": false,
};

function issueCertificate(folder: string, profile: string) {
  // The signing key is needed only until the leaf and the profile's trust store exist.
  using issuer = mkdtempDisposableSync(join(folder, "issuer-"));
  const caKey = join(issuer.path, "ca-key.pem");
  const ca = join(issuer.path, "ca.pem");
  const csr = join(issuer.path, "server.csr");
  const extensions = join(issuer.path, "extensions.cnf");
  const certFile = join(folder, "server.pem");
  const keyFile = join(folder, "server-key.pem");
  const run = (command: string, args: string[]) => execFileSync(command, args, { stdio: "pipe" });
  run("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-noenc", "-days", "1",
    "-subj", `/CN=${caName}`, "-addext", "basicConstraints=critical,CA:TRUE,pathlen:0",
    "-addext", "keyUsage=critical,keyCertSign,cRLSign", "-keyout", caKey, "-out", ca]);
  run("openssl", ["req", "-new", "-newkey", "rsa:2048", "-noenc", "-subj", "/CN=127.0.0.1",
    "-keyout", keyFile, "-out", csr]);
  writeFileSync(extensions, "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n");
  run("openssl", ["x509", "-req", "-in", csr, "-CA", ca, "-CAkey", caKey, "-CAcreateserial",
    "-days", "1", "-extfile", extensions, "-out", certFile]);
  run("certutil", ["-N", "-d", `sql:${profile}`, "--empty-password"]);
  run("certutil", ["-A", "-d", `sql:${profile}`, "-n", caName, "-t", "C,,", "-a", "-i", ca]);
  return { certFile, keyFile };
}

export type TrustedPreview = {
  certFile: string;
  keyFile: string;
  browser: BrowserContext;
};

/** Only for stand-in previews served on 127.0.0.1. The callback owns the server's lifetime. */
export async function withTrustedPreview<T>(run: (preview: TrustedPreview) => Promise<T>): Promise<T> {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "remote-preview-trust-"));
  const profile = join(scratch.path, "firefox");
  mkdirSync(profile, { mode: 0o700 });
  const certificate = issueCertificate(scratch.path, profile);
  const browser = await firefox.launchPersistentContext(profile, {
    firefoxUserPrefs: previewFirefoxPrefs,
    ignoreHTTPSErrors: false,
    viewport: { width: 390, height: 844 },
  });
  try {
    return await run({ ...certificate, browser });
  } finally {
    await browser.close();
  }
}
