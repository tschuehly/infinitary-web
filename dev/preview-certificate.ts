import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const address = process.env.PREVIEW_LAN_ADDRESS ?? "";
if (isIP(address) !== 4) throw new Error("Set PREVIEW_LAN_ADDRESS to the preview's IPv4 address");
const previousMask = process.umask(0o077);
try {
  const folder = mkdtempSync(join(process.env.PREVIEW_CERT_PARENT ?? tmpdir(), "remote-preview-cert-"));
  chmodSync(folder, 0o700);
  const ca = join(folder, "ca.pem");
  const caKey = join(folder, "ca-key.pem");
  const cert = join(folder, "server.pem");
  const key = join(folder, "server-key.pem");
  const csr = join(folder, "server.csr");
  const extensions = join(folder, "extensions.cnf");
  const run = (args: string[]) => execFileSync("openssl", args, { stdio: ["ignore", "pipe", "pipe"] });
  run(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=Disposable Remote Preview CA", "-addext", "basicConstraints=critical,CA:TRUE,pathlen:0", "-addext", "keyUsage=critical,keyCertSign,cRLSign", "-keyout", caKey, "-out", ca]);
  run(["req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=Remote Preview", "-keyout", key, "-out", csr]);
  writeFileSync(extensions, `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:${address}\n`);
  run(["x509", "-req", "-in", csr, "-CA", ca, "-CAkey", caKey, "-CAcreateserial", "-days", "1", "-extfile", extensions, "-out", cert]);
  const fingerprint = run(["x509", "-in", ca, "-noout", "-fingerprint", "-sha256"]).toString().trim();
  console.log(JSON.stringify({ folder, ca, cert, key, fingerprint, address }, null, 2));
} finally {
  process.umask(previousMask);
}
