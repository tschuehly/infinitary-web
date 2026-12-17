import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID, X509Certificate } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";
import { WebSocketServer } from "ws";

// Infinitary 0.8.19 askCard.ts and askToKeep.ts: one new value and one replacement in a host offer.
export function secretCard(pass = "pass-keep", offerId = "offer-1") {
  const fields = [
    { id: "s1", name: "DHL_API_KEY", place: "production" },
    { id: "s2", name: "DHL_API_SECRET", place: "production", replaces: { ref: "dhl-api-secret", version: 2 } },
  ];
  return {
    id: "card-secrets-ask-firstmate-tracking", author: "host", meta: "firstmate", title: "Add DHL_API_KEY and DHL_API_SECRET",
    body: `<style>.secret-ask-reason{margin:0}</style><div class="secret-ask"><p class="secret-ask-reason" dir="auto">“Needed to track parcels.”</p><p class="secret-ask-asked">Asked by the first mate</p><p data-inf-secret-elsewhere>No field shows here? Answer this card in Infinitary on the first mate’s computer, or update Infinitary on this one.</p></div>`,
    actions: [
      { id: "pass-dont", label: "Don’t save", variant: "ghost", declines: true, effect: { kind: "host", op: "secrets-decision", arg: "pass-dont" } },
      { id: pass, label: "Save secrets", variant: "primary", default: true, effect: { kind: "host", op: "secrets-keep", arg: JSON.stringify({ fields }) } },
    ],
    offerId, lifecycleId: "life-1",
  };
}

// Infinitary 0.8.19 settings.offer and answersForUse: a fresh pass identifies the choice across locales.
export function secretUseCard() {
  const decision = (kind: string, label: string, primary = false) => {
    const id = `${kind}:${randomUUID()}`;
    return { id, label, default: primary, variant: primary ? "primary" : "ghost", effect: { kind: "host", op: "secrets-decision", arg: id } };
  };
  return {
    id: `card-secrets-use-${randomUUID()}`, author: "host", meta: "Track a parcel", title: "Give the DHL_API_KEY to python3?",
    body: `<div class="secret-request"><p>Runs <code>/usr/bin/python3 tracking.py</code></p><p>“Check the latest parcel status.”</p></div>`,
    actions: [decision("allow-once", "Only this time", true), decision("deny", "Not now"),
      decision("allow-always", "Always allow"), decision("allow-task", "Allow for this task")],
    offerId: randomUUID(), lifecycleId: randomUUID(),
  };
}

/** A disposable protocol-16 peer. Only the test can inspect received frames, in memory. */
export async function testDoor(folder: string) {
  const dir = join(folder, "local-door");
  mkdirSync(dir, { mode: 0o700 });
  const pem = join(folder, "server.pem");
  const cert = execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=Infinitary local door", "-keyout", pem], { stdio: ["ignore", "pipe", "pipe"] });
  const server = createServer({ cert, key: readFileSync(pem) });
  const sockets = new WebSocketServer({ noServer: true });
  const key = randomBytes(32).toString("hex");
  const pin = createHash("sha256").update(new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" })).digest("base64url");
  const write = (name: string, value: string) => writeFileSync(join(dir, name), `${value}\n`, { mode: 0o600 });
  const peer = {
    write, pin,
    upgrades: [] as { path?: string; tls: string | null; keyMatches: boolean; origin?: string }[],
    frames: [] as unknown[],
    messages: (frame: object) => [JSON.stringify(frame)],
    welcome: { t: "welcome", protocolVersion: "16.0.0", changes: ["secrets-ask"], access: "full", epoch: "home", seq: 0, catchUp: "reload" },
    reply: (id: number): object | null => ({ t: "result", id, ok: true, value: { kept: true } }),
    async [Symbol.asyncDispose]() {
      for (const ws of sockets.clients) ws.terminate();
      sockets.close();
      await server[Symbol.asyncDispose]();
    },
  };
  server.on("upgrade", (request, socket, head) => {
    const keyMatches = request.headers["x-infinitary-local-key"] === key;
    peer.upgrades.push({ path: request.url, tls: (socket as TLSSocket).getProtocol(), keyMatches, origin: request.headers.origin });
    if (!keyMatches || request.headers.origin || request.url !== "/connection") {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(request, socket, head, (ws) => {
      const send = (frame: object) => {
        for (const message of peer.messages(frame)) ws.send(message);
      };
      ws.on("message", (data) => {
        const frame = JSON.parse(data.toString());
        peer.frames.push(frame);
        if (frame.t === "hello") return send(peer.welcome);
        const answer = peer.reply(frame.id);
        if (!answer) return ws.terminate();
        send({ t: "push", seq: 1, channel: "inf:cards", payload: {} });
        send(answer);
      });
    });
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  write("address", `127.0.0.1:${(server.address() as AddressInfo).port}`);
  write("pin", pin);
  write("key", key);
  return peer;
}
