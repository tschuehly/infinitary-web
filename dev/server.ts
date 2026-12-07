import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import { networkInterfaces } from "node:os";
import { resolve } from "node:path";
import { serve } from "@hono/node-server";
import { createApp } from "../src/app.ts";
import { decide, type Interface } from "../src/access.ts";
import { axi } from "../src/axi.ts";
import { sampleState } from "../test/sample.ts";

const state = process.env.PREVIEW_STATE;
if (!state) throw new Error("PREVIEW_STATE is required");
writeFileSync(state, JSON.stringify(sampleState()), { mode: 0o600 });
process.env.STANDIN_STATE = state;
const certFile = process.env.PREVIEW_CERT;
const keyFile = process.env.PREVIEW_CERT_KEY;
if (Boolean(certFile) !== Boolean(keyFile)) throw new Error("PREVIEW_CERT and PREVIEW_CERT_KEY must be supplied together");
const lanAddress = process.env.PREVIEW_LAN_ADDRESS;
const lanKeyFile = process.env.PREVIEW_LAN_KEY_FILE;
if (lanAddress && (!certFile || !keyFile || !lanKeyFile)) throw new Error("LAN preview requires HTTPS and PREVIEW_LAN_KEY_FILE");
const interfaces = (): Interface[] => Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
  (addresses ?? []).map(({ address, netmask, family }) => ({ name, address, netmask, family })));
if (lanAddress && !interfaces().some((one) => /^(en|eth|wl)/.test(one.name) && one.family === "IPv4" && one.address === lanAddress))
  throw new Error("PREVIEW_LAN_ADDRESS must be an IPv4 wired or Wi-Fi address on this computer");
if (lanKeyFile && !existsSync(lanKeyFile)) writeFileSync(lanKeyFile, randomBytes(24).toString("hex"), { mode: 0o600, flag: "wx" });
const lanKey = lanKeyFile ? readFileSync(lanKeyFile, "utf8").trim() : "preview-only-not-a-real-key";
if (lanAddress && lanKey.length < 16) throw new Error("Preview LAN key must contain at least 16 characters");
const { app } = createApp({
  axi: axi(resolve("test/standin/infinitary-axi.mjs")),
  lanKey,
  gate: async (c, signedIn) => {
    if (!lanAddress) return { allow: true, via: "tailnet" };
    const socket = (c.env as { incoming: import("node:http").IncomingMessage }).incoming.socket;
    return decide({ peer: socket.remoteAddress ?? "", local: socket.localAddress ?? "" }, { interfaces: interfaces(), lan: true, signedIn });
  },
});
const tls = certFile && keyFile ? { createServer: createHttpsServer, serverOptions: { cert: readFileSync(certFile), key: readFileSync(keyFile) } } : {};
let revision = process.env.PREVIEW_REVISION ?? "0";
process.on("message", (message) => { if (typeof message === "string") revision = message; });
serve({ ...tls, hostname: lanAddress ?? "127.0.0.1", port: Number(process.env.PREVIEW_PORT ?? 18764), async fetch(request, env) {
  const url = new URL(request.url);
  if (request.method !== "GET" && request.method !== "HEAD" && !(lanAddress && request.method === "POST" && url.pathname === "/signin")) return new Response("Preview is read-only", { status: 403 });
  if (url.pathname === "/__preview/revision") return new Response(revision, { headers: { "cache-control": "no-store" } });
  if (url.pathname === "/__preview/client.js") return new Response(`let revision = document.querySelector('meta[name="preview-revision"]').content;
setInterval(async () => { try { const r = await fetch('/__preview/revision', {cache:'no-store'}); if (r.ok && await r.text() !== revision) location.reload(); } catch {} }, 200);`, { headers: { "content-type": "text/javascript", "cache-control": "no-store" } });
  const response = await app.fetch(request, env);
  if (!response.headers.get("content-type")?.includes("text/html")) return response;
  const html = (await response.text()).replace("</head>", `<meta name="preview-revision" content="${revision}"><style>.bar { top: 22px }</style><script src="/__preview/client.js" defer></script></head>`).replace("<body>", '<body><div style="position:sticky;top:0;z-index:4;height:22px;background:#ffe08a;color:#111;text-align:center;font:12px/22px sans-serif">TEST PREVIEW · read only</div>');
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(html, { status: response.status, headers });
} }, () => process.send?.("ready"));
