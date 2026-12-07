import { execFile } from "node:child_process";
import { randomInt } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { homedir, networkInterfaces } from "node:os";
import { join } from "node:path";
import { createSecureContext, type SecureContext } from "node:tls";
import { promisify } from "node:util";
import { serve } from "@hono/node-server";
import { decide, type Interface, plainAddress } from "./access.ts";
import { createApp } from "./app.ts";
import { axi } from "./axi.ts";
import { parseCertificate, tailscale } from "./tailscale.ts";

const run = promisify(execFile);
const folder = process.env.INFINITARY_REMOTE_CONFIG ?? join(homedir(), ".config", "infinitary-remote");
mkdirSync(folder, { recursive: true, mode: 0o700 });
const configFile = join(folder, "config.json");

const config: { login?: string; port?: number; command?: string; tailscale?: string; lan?: boolean; lanCertificate?: string; lanCertificateKey?: string } = existsSync(
  configFile,
)
  ? JSON.parse(readFileSync(configFile, "utf8"))
  : {};
const port = config.port ?? 8443;
const lan = config.lan ?? false;
const command = config.command ?? "/Applications/Infinitary.app/Contents/Resources/axi-bin/infinitary-axi";
const network = tailscale(config.tailscale ?? "/usr/local/bin/tailscale");
const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

/** Characters that cannot be mistaken for one another when typed on a phone. */
const TYPEABLE = `${"abcdefghjkmnpqrstvwxyz"}${"23456789"}`;
const keyFile = join(folder, "lan-key");
if (!existsSync(keyFile)) {
  const group = () => Array.from({ length: 4 }, () => TYPEABLE[randomInt(TYPEABLE.length)]).join("");
  writeFileSync(keyFile, `${[group(), group(), group(), group()].join("-")}\n`, { mode: 0o600 });
}
const lanKey = readFileSync(keyFile, "utf8").trim();
if (lanKey.replace(/[^a-z0-9]/gi, "").length < 16) throw new Error(`${keyFile} holds a key under 16 characters`);

if (Boolean(config.lanCertificate) !== Boolean(config.lanCertificateKey))
  throw new Error("lanCertificate and lanCertificateKey must be configured together");
const certFile = config.lanCertificate ?? join(folder, "lan-cert.pem");
const certKeyFile = config.lanCertificateKey ?? join(folder, "lan-cert-key.pem");
if (!config.lanCertificate && (!existsSync(certFile) || !existsSync(certKeyFile)))
  await run("/usr/bin/openssl", [
    ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "825", "-subj", "/CN=infinitary-remote"],
    ...["-keyout", certKeyFile, "-out", certFile],
  ]);
chmodSync(certKeyFile, 0o600);
const ownCertificate = { cert: readFileSync(certFile), key: readFileSync(certKeyFile) };

let tailnetCertificate: { name: string; context: SecureContext } | undefined;
async function renewTailnetCertificate() {
  try {
    const { domain, pem } = await network.certificate();
    tailnetCertificate = { name: domain, context: createSecureContext(parseCertificate(pem)) };
    log(`tailnet: https://${domain}:${port}`);
  } catch {
    log("tailnet: no Tailscale certificate (is Tailscale on, with HTTPS Certificates enabled?)");
  }
}
// Not awaited: Tailscale may take long to say it has none, and the local network must not wait on it.
void renewTailnetCertificate();
setInterval(renewTailnetCertificate, 24 * 60 * 60 * 1000).unref();

function interfaces(): Interface[] {
  return Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
    (addresses ?? []).map(({ address, netmask, family }) => ({ name, address, netmask, family })),
  );
}

const infinitary = axi(command);
// Said once at start so the log names a mismatch; every later call checks again.
infinitary.supported().catch((failure: Error) => log(failure.message));

const { app } = createApp({
  axi: infinitary,
  lanKey,
  log,
  async gate(c, signedIn) {
    const socket = (c.env as { incoming: import("node:http").IncomingMessage }).incoming.socket;
    const connection = { peer: socket.remoteAddress ?? "", local: socket.localAddress ?? "" };
    const tailnet = await network.self();
    const onTailnet = tailnet?.selfAddresses.some((one) => plainAddress(one) === plainAddress(connection.local));
    return decide(connection, {
      interfaces: interfaces(),
      tailnet,
      whois: onTailnet ? await network.whois(plainAddress(connection.peer), socket.remotePort ?? 0) : undefined,
      login: config.login,
      lan,
      signedIn,
    });
  },
});

serve(
  {
    fetch: app.fetch,
    port,
    hostname: "::",
    createServer,
    serverOptions: {
      ...ownCertificate,
      SNICallback: (name, done) =>
        done(null, name === tailnetCertificate?.name ? tailnetCertificate.context : undefined),
    },
  },
  () => {
    if (!config.login) log(`no login in ${configFile}: the tailnet is refused`);
    if (!lan) log(`local network: off ("lan": true in ${configFile} turns it on)`);
    else
      for (const one of interfaces())
        if (one.family === "IPv4" && /^(en|eth|wl)/.test(one.name))
          log(`local network: https://${one.address}:${port} (key in ${keyFile})`);
  },
);
