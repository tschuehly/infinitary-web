/**
 * Who may reach the server. Every press carries the owner's full authority, so
 * anything that cannot be established is a no. This is the rule for the tailnet
 * and the local network; the Cloudflare tunnel's is in cloudflare.ts.
 */

export type Interface = { name: string; address: string; netmask: string; family: "IPv4" | "IPv6" };

export type Whois = { login: string; nodeId: string; tagged: boolean };

export type Tailnet = { selfNodeId: string; selfAddresses: string[] };

export type Connection = { peer: string; local: string };

export type Facts = {
  interfaces: Interface[];
  /** Absent when Tailscale is off or unreadable. */
  tailnet?: Tailnet;
  /** Absent when Tailscale does not know the peer. */
  whois?: Whois;
  /** The one Tailscale login accepted; absent refuses the whole tailnet. */
  login?: string;
  lan: boolean;
  /** The request carries the session a device gets for typing the key. */
  signedIn: boolean;
};

export type Decision =
  | { allow: true; via: "tailnet" | "lan" | "cloudflare" }
  | { allow: false; reason: string; signIn?: true };

/** IPv4 peers of a dual-stack socket arrive mapped into IPv6; link-local ones carry a zone. */
export function plainAddress(address: string): string {
  const bare = address.replace(/%.*$/, "").toLowerCase();
  return bare.startsWith("::ffff:") && bare.includes(".") ? bare.slice(7) : bare;
}

function ipv4Number(address: string): number | undefined {
  const parts = address.split(".");
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) < 256))
    return undefined;
  return parts.reduce((sum, part) => sum * 256 + Number(part), 0);
}

function within(address: string, network: string, netmask: string): boolean {
  const a = ipv4Number(address);
  const n = ipv4Number(network);
  const m = ipv4Number(netmask);
  if (a === undefined || n === undefined || m === undefined || m === 0) return false;
  return (a & m) >>> 0 === (n & m) >>> 0;
}

function isPrivate(address: string): boolean {
  return (
    within(address, "10.0.0.0", "255.0.0.0") ||
    within(address, "172.16.0.0", "255.240.0.0") ||
    within(address, "192.168.0.0", "255.255.0.0")
  );
}

/** Wired and Wi-Fi only: virtual machine bridges and tunnels are not the local network. */
const LAN_INTERFACE = /^(en|eth|wl)/;

export function isThisComputer(address: string, facts: Pick<Facts, "interfaces" | "tailnet">): boolean {
  const peer = plainAddress(address);
  return (
    peer === "::1" ||
    peer.startsWith("127.") ||
    facts.interfaces.some((one) => plainAddress(one.address) === peer) ||
    (facts.tailnet?.selfAddresses.some((one) => plainAddress(one) === peer) ?? false)
  );
}

export function decide(connection: Connection, facts: Facts): Decision {
  const peer = plainAddress(connection.peer);
  const local = plainAddress(connection.local);
  if (!peer || !local) return { allow: false, reason: "unknown connection" };
  if (isThisComputer(peer, facts)) return { allow: false, reason: "a program on this computer" };

  if (facts.tailnet?.selfAddresses.some((one) => plainAddress(one) === local)) {
    const { whois, login, tailnet } = facts;
    if (!login) return { allow: false, reason: "no Tailscale login is configured" };
    if (!whois) return { allow: false, reason: "Tailscale does not know this device" };
    if (whois.nodeId === tailnet.selfNodeId) return { allow: false, reason: "a program on this computer" };
    if (whois.tagged) return { allow: false, reason: "a tagged device has no person" };
    if (whois.login !== login) return { allow: false, reason: "signed in as someone else" };
    return { allow: true, via: "tailnet" };
  }

  if (!facts.lan) return { allow: false, reason: "local network access is off" };
  const here = facts.interfaces.find(
    (one) => one.family === "IPv4" && LAN_INTERFACE.test(one.name) && one.address === local,
  );
  if (!here || !isPrivate(local) || !within(peer, local, here.netmask))
    return { allow: false, reason: "not on the local network" };
  if (!facts.signedIn) return { allow: false, reason: "this device has not entered the key", signIn: true };
  return { allow: true, via: "lan" };
}
