import { execFile } from "node:child_process";
import { createHmac, randomInt } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { homedir, networkInterfaces } from "node:os";
import { join } from "node:path";
import { createSecureContext, type SecureContext } from "node:tls";
import { promisify } from "node:util";
import { serve } from "@hono/node-server";
import { decide, type Interface, plainAddress } from "./access.ts";
import { adminService } from "./admin.ts";
import { createApp } from "./app.ts";
import { axi } from "./axi.ts";
import { behindAccess, cloudflareAccess, cloudflareSettings, serveCloudflare } from "./cloudflare.ts";
import { watchCheckout } from "./restart.ts";
import { keepCertificate, parseCertificate, tailscale } from "./tailscale.ts";

const run = promisify(execFile);
const folder = process.env.INFINITARY_WEB_CONFIG ?? join(homedir(), ".config", "infinitary-web");
mkdirSync(folder, { recursive: true, mode: 0o700 });
const configFile = join(folder, "config.json");

const config: { login?: string; port?: number; command?: string; tailscale?: string; lan?: boolean; lanCertificate?: string; lanCertificateKey?: string; cloudflare?: unknown; adminApproval?: string } = existsSync(
  configFile,
)
  ? JSON.parse(readFileSync(configFile, "utf8"))
  : {};
const port = config.port ?? 8443;
const lan = config.lan ?? false;
const cloudflare = config.cloudflare === undefined ? undefined : cloudflareSettings(config.cloudflare);
/** The Mac's admin approval service, which listens on loopback only. */
const adminAddress = config.adminApproval ?? "http://127.0.0.1:8481";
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
    ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "825", "-subj", "/CN=infinitary-web"],
    ...["-keyout", certKeyFile, "-out", certFile],
  ]);
chmodSync(certKeyFile, 0o600);
const ownCertificate = { cert: readFileSync(certFile), key: readFileSync(certKeyFile) };

let tailnetCertificate: { name: string; context: SecureContext } | undefined;
let saidMissing = false;
// In the background: Tailscale may take long to say it has none, and the local network must not wait on it.
keepCertificate(
  network.certificate,
  ({ domain, pem }) => {
    tailnetCertificate = { name: domain, context: createSecureContext(parseCertificate(pem)) };
    saidMissing = false;
    log(`tailnet: https://${domain}:${port}`);
  },
  () => {
    if (!saidMissing)
      log("tailnet: no Tailscale certificate (is Tailscale on, with HTTPS Certificates enabled?); asking again every 30 s");
    saidMissing = true;
  },
);

function interfaces(): Interface[] {
  return Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
    (addresses ?? []).map(({ address, netmask, family }) => ({ name, address, netmask, family })),
  );
}

const infinitary = axi(command);
// Said once at start so the log names a mismatch; every later call checks again.
infinitary.supported().catch((failure: Error) => log(failure.message));

const userData = join(homedir(), "Library", "Application Support", "infinitary");
const binding = (identity: string) => createHmac("sha256", lanKey).update(identity).digest("base64url");
const { app } = createApp({
  axi: infinitary,
  push: { folder, access: {
    lan: lan ? binding("lan") : undefined,
    tailnet: config.login ? binding(`tailnet:${config.login}`) : undefined,
    cloudflare: cloudflare ? binding(`cloudflare:${JSON.stringify(cloudflare)}`) : undefined,
  } },
  taskRoot: join(userData, "crewmates"),
  doorFolder: join(userData, "local-door"),
  lanKey,
  log,
  admin: adminService(adminAddress),
  gate: behindAccess(async (c, signedIn) => {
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
  }),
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

if (cloudflare)
  serveCloudflare(app, cloudflareAccess(cloudflare), cloudflare.port, () =>
    log(`cloudflare: https://${cloudflare.hostname} (tunnel to http://127.0.0.1:${cloudflare.port})`),
  );

// Run as a login service (output to a log, not a terminal), the server keeps to the code in its checkout: when a
// change merges there, it exits and the service manager starts the new code. From a terminal nothing restarts it.
if (!process.stdout.isTTY)
  void watchCheckout(join(import.meta.dirname, ".."), (from, to) => {
    log(`checkout moved from ${from.slice(0, 7)} to ${to.slice(0, 7)}: exiting so the service starts the new code`);
    process.exit(0);
  }).then((watching) =>
    log(watching ? "restarts when its checkout moves, as when a change merges" : "not a git checkout: changes there will not restart the server"),
  );
