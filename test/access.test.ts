/**
 * The access rule: only the
 * owner's own signed-in devices may read or press, over Tailscale or the
 * local network, and a program on this computer never can.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { decide, type Facts, type Interface, type Whois } from "../src/access.ts";

const interfaces: Interface[] = [
  { name: "lo0", address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4" },
  { name: "lo0", address: "::1", netmask: "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", family: "IPv6" },
  { name: "en0", address: "192.168.1.157", netmask: "255.255.255.0", family: "IPv4" },
  { name: "en0", address: "fe80::1c%en0", netmask: "ffff:ffff:ffff:ffff::", family: "IPv6" },
  { name: "en5", address: "203.0.113.5", netmask: "255.255.255.0", family: "IPv4" },
  { name: "bridge100", address: "192.168.64.1", netmask: "255.255.255.0", family: "IPv4" },
  { name: "utun4", address: "100.100.1.2", netmask: "255.255.255.255", family: "IPv4" },
];
const tailnet = { selfNodeId: "nSELF", selfAddresses: ["100.100.1.2", "fd7a:115c:a1e0::1:2"] };
const login = "owner@github";

const own = [
  "127.0.0.1", "127.8.8.8", "::1", "::ffff:127.0.0.1", "192.168.1.157", "::ffff:192.168.1.157",
  "fe80::1c%en0", "203.0.113.5", "192.168.64.1", "100.100.1.2", "fd7a:115c:a1e0::1:2",
];
const others = [
  "100.64.0.9", "fd7a:115c:a1e0::9", "192.168.1.40", "::ffff:192.168.1.40", "192.168.2.40",
  "192.168.64.2", "203.0.113.9", "8.8.8.8", "",
];
const locals = [
  "100.100.1.2", "fd7a:115c:a1e0::1:2", "192.168.1.157", "::ffff:192.168.1.157",
  "203.0.113.5", "192.168.64.1", "127.0.0.1", "",
];
const whoises: (Whois | undefined)[] = [undefined];
for (const nodeId of ["nPHONE", "nSELF"])
  for (const who of [login, "guest@github"])
    for (const tagged of [false, true]) whoises.push({ nodeId, login: who, tagged });

/** The rule, written from the words above rather than from the code. */
function allowed(peer: string, local: string, facts: Facts): "tailnet" | "lan" | undefined {
  if (peer === "" || own.includes(peer)) return undefined;
  const viaTailnet = facts.tailnet !== undefined && ["100.100.1.2", "fd7a:115c:a1e0::1:2"].includes(local);
  if (viaTailnet) {
    const device = facts.whois;
    const theirs = device && !device.tagged && device.nodeId !== "nSELF" && device.login === facts.login;
    return theirs ? "tailnet" : undefined;
  }
  const sameNetwork =
    ["192.168.1.157", "::ffff:192.168.1.157"].includes(local) &&
    ["192.168.1.40", "::ffff:192.168.1.40"].includes(peer);
  return facts.lan && facts.signedIn && sameNetwork ? "lan" : undefined;
}

test("every combination of peer, address and sign-in follows the access rule", () => {
  let cases = 0;
  const through = new Set<string>();
  for (const peer of [...own, ...others])
    for (const local of locals)
      for (const whois of whoises)
        for (const configured of [login, undefined])
          for (const known of [tailnet, undefined])
            for (const lan of [true, false])
              for (const signedIn of [true, false]) {
                const facts: Facts = { interfaces, tailnet: known, whois, login: configured, lan, signedIn };
                const decision = decide({ peer, local }, facts);
                const got = decision.allow ? decision.via : undefined;
                assert.equal(got, allowed(peer, local, facts), JSON.stringify({ peer, local, facts }));
                if (got) through.add(got);
                cases++;
              }
  assert.equal(cases, 20 * 8 * 9 * 16);
  assert.deepEqual([...through].sort(), ["lan", "tailnet"]);
});
