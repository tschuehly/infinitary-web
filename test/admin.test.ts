/**
 * The Admin tab (the owner's ask: approve the crew's admin commands from the web app, no Touch ID on the Mac).
 * The admin service is a real HTTP server speaking tschuehly-config's wire: GET /requests and
 * POST /requests/<id>/approve|refuse with {digest} and the Access token in cf-access-jwt-assertion.
 */
import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { adminService } from "../src/admin.ts";
import { createApp } from "../src/app.ts";
import { axi } from "../src/axi.ts";
import { sampleState } from "./sample.ts";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ID = "0123456789abcdef0123456789abcdef";
const DIGEST = "d".repeat(64);
const SITE = `https://approve.example.test/requests/${ID}`;
const request = (extra: object = {}) => ({
  id: ID, argv: ["/usr/bin/true", "--flag"], cwd: "/Users/example/config", reason: "prove approval", task: "TSC-9",
  requestedAt: Date.now() - 5 * 60_000, expiresAt: Date.now() + 1000, digest: DIGEST, state: "pending", ...extra,
});
const accessToken = (iat: number) =>
  ["x", Buffer.from(JSON.stringify({ iat })).toString("base64url"), "y"].join(".");

async function start(t: TestContext, requests: object[], way: "cloudflare" | "tailnet" = "cloudflare", answer = { status: 200, body: { state: "running" } as object }) {
  const decisions: { url: string; headers: IncomingHttpHeaders; body: string }[] = [];
  const service = createServer((req, res) => {
    if (req.method === "GET") return res.writeHead(200).end(JSON.stringify({ on: true, requests }));
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      decisions.push({ url: req.url!, headers: req.headers, body });
      res.writeHead(answer.status).end(JSON.stringify(answer.body));
    });
  }).listen(0, "127.0.0.1");
  await new Promise((done) => service.once("listening", done));
  t.after(() => service.close());

  const file = join(mkdtempSync(join(tmpdir(), "infinitary-web-")), "state.json");
  writeFileSync(file, JSON.stringify(sampleState()));
  process.env.STANDIN_STATE = file;
  const logged: string[] = [];
  const { app, token } = createApp({
    axi: axi(fileURLToPath(new URL("./standin/infinitary-axi.mjs", import.meta.url))),
    lanKey: "abcd-efgh-jkmn-pqrs",
    admin: adminService(`http://127.0.0.1:${(service.address() as AddressInfo).port}`),
    log: (line) => logged.push(line),
    gate: async () => ({ allow: true, via: way }),
  });
  const press = (what: string, digest: string = DIGEST, headers: Record<string, string> = {}) =>
    app.request(`/admin/requests/${ID}/${what}`, {
      method: "POST",
      headers: { host: "mac", origin: "https://mac", "x-axr-token": token, "content-type": "application/json", ...headers },
      body: JSON.stringify({ digest }),
    });
  const list = async (iat: number) =>
    (await app.request("/fragments/admin", { headers: { "cf-access-jwt-assertion": accessToken(iat) } })).text();
  return { app, press, list, decisions, logged };
}
const now = () => Math.floor(Date.now() / 1000);

test("a request lists its command, folder, reason, task and age, and the count says how many wait", async (t) => {
  const { list, app } = await start(t, [request(), request({ id: "f".repeat(32) })]);
  const html = await list(now());
  assert.match(html, /<code class="command">\/usr\/bin\/true --flag<\/code>/);
  assert.match(html, /<dt>Folder<\/dt><dd>\/Users\/example\/config<\/dd>/);
  assert.match(html, /<dt>Reason<\/dt><dd>prove approval<\/dd>/);
  assert.match(html, /<dt>Task<\/dt><dd>TSC-9<\/dd>/);
  assert.match(html, /<dt>Asked<\/dt><dd>5m<\/dd>/);
  assert.deepEqual(await (await app.request("/admin/count")).json(), { count: 2 });
});

test("with an approveUrl the tab links to it and offers no Approve or Refuse, whatever the address", async (t) => {
  for (const way of ["cloudflare", "tailnet"] as const) {
    const { list } = await start(t, [request({ approveUrl: SITE })], way);
    const html = await list(now());
    assert.match(html, new RegExp(`<a class="choice primary" href="${SITE}" target="_blank" rel="noopener">`));
    assert.doesNotMatch(html, /Approve<|Refuse<|data-admin=/);
  }
});

test("an approveUrl that is not plain https is dropped, so no script link reaches the page", async (t) => {
  const { list } = await start(t, [request({ approveUrl: "javascript:alert(1)" })]);
  const html = await list(now());
  assert.doesNotMatch(html, /javascript:/);
  assert.match(html, /data-admin="approve"/);
});

test("without an approveUrl the Cloudflare address shows Approve and Refuse carrying the digest", async (t) => {
  const { list } = await start(t, [request()]);
  const html = await list(now() - 10);
  assert.match(html, new RegExp(`data-admin="approve" data-admin-id="${ID}" data-digest="${DIGEST}">Approve`));
  assert.match(html, /data-admin="refuse"/);
  assert.doesNotMatch(html, / disabled/);
});

test("a sign-in too old for the service's 2 minute limit disables the buttons and asks to sign in again", async (t) => {
  const { list } = await start(t, [request()]);
  const html = await list(now() - 100);
  assert.match(html, /data-admin="approve"[^>]* disabled>/);
  assert.match(html, /<a href="\/cdn-cgi\/access\/logout">Sign in again<\/a>/);
});

test("over the tailnet the tab is read-only and an approval is refused without reaching the service", async (t) => {
  const { list, press, decisions } = await start(t, [request()], "tailnet");
  const html = await list(now());
  assert.match(html, /Read-only here/);
  assert.doesNotMatch(html, /data-admin=/);
  const refused = await press("approve", DIGEST, { "cf-access-jwt-assertion": accessToken(now()) });
  assert.equal(refused.status, 403);
  assert.equal(decisions.length, 0);
});

test("an approval on the Cloudflare address passes the browser's token and the listed digest to the service", async (t) => {
  const { press, decisions, logged } = await start(t, [request()]);
  const token = accessToken(now());
  const done = await press("approve", DIGEST, { "cf-access-jwt-assertion": token });
  assert.equal(done.status, 200);
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0]!.url, `/requests/${ID}/approve`);
  assert.equal(decisions[0]!.headers["cf-access-jwt-assertion"], token);
  assert.deepEqual(JSON.parse(decisions[0]!.body), { digest: DIGEST });
  assert.equal(logged.some((line) => line.includes(token)), false);
});

test("a refusal sends refuse, and the service's own words come back when it refuses the token", async (t) => {
  const { press, decisions, logged } = await start(t, [request()], "cloudflare", {
    status: 403,
    body: { error: "an Access token older than 120 seconds: sign in again" },
  });
  const answer = await press("refuse", DIGEST, { "cf-access-jwt-assertion": accessToken(now() - 300) });
  assert.equal(decisions[0]!.url, `/requests/${ID}/refuse`);
  assert.equal(answer.status, 409);
  assert.deepEqual(await answer.json(), { error: "an Access token older than 120 seconds: sign in again", code: "ADMIN_REFUSED" });
  // The private failure log counts the decision without the token, digest or service's explanation.
  assert.deepEqual(logged, ["failed action=admin reason=refused"]);
});

test("a press without a token, a digest or a valid word sends nothing", async (t) => {
  const { press, decisions } = await start(t, [request()]);
  assert.equal((await press("approve")).status, 403);
  assert.equal((await press("approve", "", { "cf-access-jwt-assertion": accessToken(now()) })).status, 400);
  assert.equal((await press("delete", DIGEST, { "cf-access-jwt-assertion": accessToken(now()) })).status, 400);
  assert.equal(decisions.length, 0);
});

test("with the service down the tab says so and the count is unknown", async (t) => {
  const { app } = await start(t, []);
  const down = createApp({
    axi: axi("/nonexistent"), lanKey: "abcd-efgh-jkmn-pqrs", admin: adminService("http://127.0.0.1:1"),
    gate: async () => ({ allow: true, via: "tailnet" }),
  }).app;
  assert.match(await (await down.request("/fragments/admin")).text(), /not reachable/);
  assert.deepEqual(await (await down.request("/admin/count")).json(), { count: null });
  assert.match(await (await app.request("/fragments/admin")).text(), /No admin requests/);
});
