import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Tailnet, Whois } from "./access.ts";

const run = promisify(execFile);

export function parseStatus(json: string): (Tailnet & { domain: string }) | undefined {
  const status = JSON.parse(json);
  const self = status.Self;
  if (status.BackendState !== "Running" || !self?.ID || !self.TailscaleIPs?.length) return undefined;
  return { selfNodeId: self.ID, selfAddresses: self.TailscaleIPs, domain: String(self.DNSName).replace(/\.$/, "") };
}

/** `status` names this node by its stable id, so `whois` is read by the same one. */
export function parseWhois(json: string): Whois | undefined {
  const { Node: node, UserProfile: user } = JSON.parse(json);
  if (!node?.StableID || !user?.LoginName) return undefined;
  return { nodeId: node.StableID, login: user.LoginName, tagged: (node.Tags?.length ?? 0) > 0 };
}

/** `tailscale cert` writing both files to stdout gives one text holding certificates and key. */
export function parseCertificate(pem: string): { cert: string; key: string } {
  const blocks = pem.match(/-----BEGIN [^-]+-----[\s\S]+?-----END [^-]+-----/g) ?? [];
  const key = blocks.filter((block) => block.includes("PRIVATE KEY"));
  const cert = blocks.filter((block) => block.startsWith("-----BEGIN CERTIFICATE-----"));
  if (key.length !== 1 || cert.length === 0) throw new Error("tailscale cert gave no certificate");
  return { cert: cert.join("\n"), key: key[0] as string };
}

export function tailscale(command: string) {
  const output = async (args: string[]) => (await run(command, args, { timeout: 30_000 })).stdout;
  let cached: { at: number; value: ReturnType<typeof parseStatus> } | undefined;

  const self = async () => {
    if (!cached || Date.now() - cached.at > 10_000)
      cached = {
        at: Date.now(),
        value: await output(["status", "--json"]).then(parseStatus).catch(() => undefined),
      };
    return cached.value;
  };

  return {
    self,
    /** Asked on every request, so a device removed or signed out stops at once. */
    whois(address: string, port: number): Promise<Whois | undefined> {
      const peer = address.includes(":") ? `[${address}]:${port}` : `${address}:${port}`;
      return output(["whois", "--json", peer]).then(parseWhois).catch(() => undefined);
    },
    async certificate(): Promise<{ domain: string; pem: string }> {
      const domain = (await self())?.domain;
      if (!domain) throw new Error("Tailscale is not running");
      // Stdout, because the Mac's Tailscale app is sandboxed from writing into other folders.
      return { domain, pem: await output(["cert", "--cert-file=-", "--key-file=-", domain]) };
    },
  };
}

/**
 * Hands Tailscale's certificate to `use`, asking again every `retry` ms until there is one, then every `renew` ms.
 * At login the service can start before Tailscale has a certificate, and a single try left the tailnet without one.
 */
export function keepCertificate(
  certificate: () => Promise<{ domain: string; pem: string }>,
  use: (got: { domain: string; pem: string }) => void,
  missing: () => void,
  { retry = 30_000, renew = 24 * 60 * 60 * 1000 } = {},
): void {
  const attempt = async () => {
    let wait = renew;
    try {
      use(await certificate());
    } catch {
      missing();
      wait = retry;
    }
    setTimeout(attempt, wait).unref();
  };
  void attempt();
}
