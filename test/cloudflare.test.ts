/**
 * The approved Cloudflare plan: the tunnel's loopback listener serves only a request
 * carrying the owner's Access token, and the Mac's other programs stay refused.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { decide } from "../src/access.ts";
import { createApp } from "../src/app.ts";
import { axi } from "../src/axi.ts";
import { behindAccess, cloudflareAccess, cloudflareSettings, serveCloudflare } from "../src/cloudflare.ts";
import { sampleState } from "./sample.ts";
import { key } from "./support/app.ts";

const HOST = "cards.example.com";
const settings = cloudflareSettings({ hostname: HOST, team: "example-team", aud: "a".repeat(64), email: "Owner@example.com" });

const pair = (kid: string) => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { kid, privateKey, jwk: { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" } };
};
const current = pair("1".repeat(64));
const rotated = pair("2".repeat(64));
const stranger = pair(current.kid);

/** An identity-based application token as Cloudflare documents it. */
function token(claims: object = {}, signer = current, alg = "RS256") {
  const now = Math.floor(Date.now() / 1000);
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const signed = `${part({ alg, kid: signer.kid, typ: "JWT" })}.${part({
    aud: [settings.aud],
    email: "owner@example.com",
    exp: now + 3600,
    iat: now,
    nbf: now,
    iss: "https://example-team.cloudflareaccess.com",
    type: "app",
    identity_nonce: "6ei69kawdKzMIAPF",
    sub: "7335d417-61da-459d-899c-0a01c76a2f94",
    country: "DE",
    ...claims,
  })}`;
  return `${signed}.${sign("RSA-SHA256", Buffer.from(signed), signer.privateKey).toString("base64url")}`;
}

/** Both listeners as main.ts wires them, the other one asking the real access rule about loopback. */
async function start(t: TestContext) {
  const file = join(mkdtempSync(join(tmpdir(), "infinitary-web-")), "state.json");
  writeFileSync(file, JSON.stringify(sampleState()));
  process.env.STANDIN_STATE = file;

  const published = [current];
  const fetched: string[] = [];
  const certs = (async (url: string) => {
    fetched.push(url);
    return Response.json({ keys: published.map((one) => one.jwk) });
  }) as typeof fetch;

  const logged: string[] = [];
  const { app, token: pageToken } = createApp({
    axi: axi(fileURLToPath(new URL("./standin/infinitary-axi.mjs", import.meta.url))),
    lanKey: key,
    log: (line) => logged.push(line),
    gate: behindAccess(async () =>
      decide({ peer: "127.0.0.1", local: "127.0.0.1" }, { interfaces: [], lan: true, signedIn: true }),
    ),
  });
  const tunnel = serveCloudflare(app, cloudflareAccess(settings, certs), 0);
  const other = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  await Promise.all([once(tunnel, "listening"), once(other, "listening")]);
  t.after(() => {
    tunnel.close();
    other.close();
  });

  /** node:http, because fetch will not send a Host of the caller's choosing. */
  const ask = (headers: Record<string, string>, { path = "/", method = "GET", body = "", server = tunnel } = {}) =>
    new Promise<{ status: number; text: string }>((resolve, reject) => {
      const { port } = server.address() as AddressInfo;
      request({ host: "127.0.0.1", port, path, method, headers: { host: HOST, ...headers } }, (answer) => {
        let text = "";
        answer.on("data", (chunk) => (text += chunk));
        answer.on("end", () => resolve({ status: answer.statusCode!, text }));
      })
        .on("error", reject)
        .end(body);
    });
  const signedIn = (value: string) => ({ "cf-access-jwt-assertion": value });
  return { ask, signedIn, logged, fetched, published, pageToken, tunnel, other };
}

// The private failure log must not repeat the sign-in explanation sent to the browser.
test("a request without the owner's Access token gets 403 and logs only an access category", async (t) => {
  const { ask, signedIn, logged } = await start(t);
  const past = Math.floor(Date.now() / 1000) - 60;
  const refusals: [string, Record<string, string>][] = [
    ["no Access token", {}],
    ["the Access token's signature does not verify", signedIn(token({}, stranger))],
    ["an Access token for another application", signedIn(token({ aud: ["b".repeat(64)] }))],
    ["an Access token of another team", signedIn(token({ iss: "https://other-team.cloudflareaccess.com" }))],
    ["an expired Access token", signedIn(token({ exp: past }))],
    ["an Access token that is not valid yet", signedIn(token({ nbf: past + 3600 }))],
    ["signed in as someone else", signedIn(token({ email: "guest@example.com" }))],
    ["another host name", { ...signedIn(token()), host: "127.0.0.1:8480" }],
    ["unreadable Access token", signedIn(token({}, current, "HS256"))],
  ];
  for (const [reason, headers] of refusals) {
    logged.length = 0;
    assert.deepEqual(await ask(headers), { status: 403, text: `Refused: ${reason}.` });
    assert.deepEqual(logged, ["failed action=read reason=access"]);
  }
  for (const path of ["/signin", "/app.js", "/events", "/manifest.webmanifest"])
    assert.equal((await ask({}, { path })).status, 403, path);
});

test("the owner's token opens the page and a press from it, which still needs its origin and page token", async (t) => {
  const { ask, signedIn, pageToken } = await start(t);
  const owner = signedIn(token());
  assert.equal((await ask(owner)).status, 200);

  const press = (extra: Record<string, string>) =>
    ask(
      { ...owner, origin: `https://${HOST}`, "x-axr-token": pageToken, "content-type": "application/json", ...extra },
      { method: "POST", path: "/say", body: JSON.stringify({ text: "hello" }) },
    );
  assert.equal((await press({})).status, 200);
  assert.equal((await press({ origin: "https://evil.example" })).text, "Refused: another site.");
  assert.equal((await press({ "x-axr-token": "old" })).status, 403);
});

test("only the tunnel's listener takes a loopback peer, and it listens on loopback alone", async (t) => {
  const { ask, signedIn, tunnel, other } = await start(t);
  assert.equal((tunnel.address() as AddressInfo).address, "127.0.0.1");
  assert.deepEqual(await ask(signedIn(token()), { server: other }), {
    status: 403,
    text: "Refused: a program on this computer.",
  });
});

test("the team's keys are kept, and read again for a key id not seen before", async (t) => {
  const { ask, signedIn, fetched, published } = await start(t);
  await ask(signedIn(token()));
  await ask(signedIn(token()));
  assert.deepEqual(fetched, ["https://example-team.cloudflareaccess.com/cdn-cgi/access/certs"]);
  published.push(rotated);
  assert.equal((await ask(signedIn(token({}, rotated)))).status, 200);
  assert.equal(fetched.length, 2);
});

test("a cloudflare block lacking a field stops the start, and the port is 8480 unless named", () => {
  assert.equal(settings.port, 8480);
  for (const name of ["hostname", "team", "aud", "email"] as const)
    assert.throws(() => cloudflareSettings({ ...settings, [name]: undefined }), new RegExp(`cloudflare\\.${name}`));
  assert.throws(() => cloudflareSettings({ ...settings, team: "example-team.cloudflareaccess.com" }), /team name alone/);
});
