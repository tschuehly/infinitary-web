/** The approved plan's "done means": what a press, a reply and a refusal send to infinitary-axi. */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { parseCertificate, parseWhois } from "../src/tailscale.ts";
import { sampleState } from "./sample.ts";
import { listen, setUp } from "./support/app.ts";

const ID = "card-1-route";

test("a card page names the version its press sends back", async () => {
  const { app, post, changes } = setUp();
  const html = await (await app.request(`/cards/${ID}`)).text();
  assert.match(html, /data-axr-version="offer-1\/life-1"/);
  const done = await post(`/cards/${ID}/act`, {
    action: "approve",
    version: "offer-1/life-1",
    answers: [["route", "tailscale"], ["anything_else", "--quick"]],
  });
  assert.equal(done.status, 200);
  assert.deepEqual(changes(), [
    ["card", "act", "--version", "offer-1/life-1", "--answer", "route=tailscale", "--answer", "anything_else=--quick",
      "--json", "--", ID, "approve"],
  ]);
});

test("a press on a redrawn card is refused in Infinitary's words and may be retried", async () => {
  const { post, changes } = setUp();
  const press = { action: "approve", version: "offer-0/life-1", answers: [] };
  for (let attempt = 0; attempt < 2; attempt++) {
    const answer = await post(`/cards/${ID}/act`, press);
    assert.deepEqual(await answer.json(), { error: "This card changed since you read it.", code: "REFUSED" });
  }
  assert.equal(changes().length, 2);
});

test("a repeated press within a minute is sent once", async () => {
  const { post, changes } = setUp();
  const press = { action: "approve", version: "offer-1/life-1", answers: [] };
  const both = await Promise.all([post(`/cards/${ID}/act`, press), post(`/cards/${ID}/act`, press)]);
  assert.deepEqual(both.map((one) => one.status), [200, 200]);
  assert.equal(changes().length, 1);
});

test("a reply sends the words and the id, words that look like flags included", async () => {
  const { app, post, changes } = setUp();
  await post(`/cards/${ID}/reply`, { text: "--help me" });
  assert.match(await (await app.request(`/cards/${ID}`)).text(), /--help me/);
  assert.deepEqual(changes(), [["card", "reply", "--json", "--", ID, "--help me"]]);
});

test("a press without a version, from another site or from an old page sends nothing", async () => {
  const { post, changes } = setUp();
  const press = { action: "approve", version: "offer-1/life-1", answers: [] };
  assert.equal((await post(`/cards/${ID}/act`, { ...press, version: "" })).status, 400);
  assert.equal((await post(`/cards/${ID}/act`, press, { origin: "https://evil.example" })).status, 403);
  assert.equal((await post(`/cards/${ID}/act`, press, { "x-axr-token": "old" })).status, 403);
  assert.equal(changes().length, 0);
});

test("a refused request gets 403 and runs no command", async () => {
  const { app, post, sent } = setUp(() => ({ allow: false, reason: "a program on this computer" }));
  const reads = ["/", `/cards/${ID}`, "/home", "/talk", "/conversation", "/activity", "/tasks", "/tasks/DEMO-13"];
  for (const path of [...reads, "/events", "/signin", "/app.js", "/pictures/a.png", "/fonts/spacegrotesk-latin.woff2"])
    assert.equal((await app.request(path)).status, 403, path);
  assert.equal((await post(`/cards/${ID}/act`, { action: "approve", version: "offer-1/life-1" })).status, 403);
  assert.equal((await post("/say", { text: "hello" })).status, 403);
  assert.deepEqual(sent(), []);
});

test("a local network device reads nothing until it enters the key", async () => {
  const { app, token, sent } = setUp((signedIn) =>
    signedIn ? { allow: true, via: "lan" } : { allow: false, reason: "this device has not entered the key", signIn: true },
  );
  assert.equal((await app.request("/")).headers.get("location"), "/signin");
  assert.equal((await app.request(`/cards/${ID}`)).status, 401);
  const signIn = (typed: string) =>
    app.request("/signin", {
      method: "POST",
      headers: { host: "mac:8443", origin: "https://mac:8443", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token, key: typed }).toString(),
    });
  assert.equal((await signIn("abcd-efgh-jkmn-pqrt")).headers.get("set-cookie"), null);
  assert.deepEqual(sent(), []);
  const cookie = (await signIn("ABCD EFGH JKMN PQRS")).headers.get("set-cookie") ?? "";
  assert.match(cookie, /^__Host-axr=.*HttpOnly; Secure; SameSite=Strict/);
  assert.equal((await app.request("/", { headers: { cookie: cookie.split(";")[0] as string } })).status, 200);
});

test("a card picture's bytes come through the command", async () => {
  const { app, file } = setUp();
  const name = "28f42758-0123456789abcdef0123456789abcdef.png";
  const bytes = Buffer.from("89504e470d0a1a0a", "hex");
  const state = { ...sampleState(), pictures: { [name]: { contentType: "image/png", data: bytes.toString("base64") } } };
  writeFileSync(file, JSON.stringify(state));
  const answer = await app.request(`/pictures/${name}`);
  assert.equal(answer.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await answer.arrayBuffer()), bytes);
});

test("with Infinitary closed the page says so", async () => {
  const { app, post, file } = setUp();
  writeFileSync(`${file}.closed`, "");
  assert.match(await (await app.request("/")).text(), /Infinitary is closed on the Mac/);
  const answer = await post(`/cards/${ID}/act`, { action: "approve", version: "offer-1/life-1", answers: [] });
  assert.deepEqual(await answer.json(), { error: "Infinitary is closed on the Mac", code: "NO_CHANNEL" });
});

test("a new card reaches an open page within five seconds", async (t) => {
  const { app, write } = setUp();
  const events = await listen(app, (stop) => t.after(stop));
  // The loop's first answer asks for everything; its last event marks that done.
  await events.until("work");
  write({ ...sampleState(), revision: 1 });
  await events.until("cards");
});

// Asked for: "In the web app the card order is always changed. should match desktop behaviour
// add new cards last". The Mac's stack sorts by priority, highest first, then oldest first.
test("Home keeps the Mac's card order: a new card goes last and a revised one keeps its place", async () => {
  const { app, write } = setUp();
  const [route, note] = sampleState().cards;
  const order = async () => ((await (await app.request("/home")).json()) as { cards: { id: string }[] }).cards.map((card) => card.id);
  assert.deepEqual(await order(), ["card-1-route", "card-2-note"]);

  const arrived = { ...note!, id: "card-3-new", title: "Pick a release date", offerId: "offer-3", lifecycleId: "life-3", createdAt: 1796510000000 };
  // A revision is a new offer on the same card; the Mac keeps its creation time.
  const revised = { ...route!, title: "Plan: a phone-sized web app, revised", offerId: "offer-1b" };
  write({ ...sampleState(), cards: [revised, note, arrived], revision: 1 });
  assert.deepEqual(await order(), ["card-1-route", "card-2-note", "card-3-new"]);
  assert.match(await (await app.request("/")).text(), /data-axr-id="card-1-route"/);

  // A put-off card the Mac raises again carries a priority above the rest and leads its stack.
  write({ ...sampleState(), cards: [{ ...arrived, priority: 1 }, revised, note], revision: 2 });
  assert.deepEqual(await order(), ["card-3-new", "card-1-route", "card-2-note"]);
});

test("whois and certificate readings are taken as Tailscale prints them", () => {
  // The shape of `tailscale whois --json` on Tailscale 1.104.7, values replaced.
  assert.deepEqual(
    parseWhois(JSON.stringify({ Node: { ID: 1, StableID: "nPHONE" }, UserProfile: { LoginName: "owner@github" } })),
    { nodeId: "nPHONE", login: "owner@github", tagged: false },
  );
  const block = (kind: string) => `-----BEGIN ${kind}-----\nAAAA\n-----END ${kind}-----`;
  assert.deepEqual(parseCertificate([block("CERTIFICATE"), block("CERTIFICATE"), block("EC PRIVATE KEY")].join("\n")), {
    cert: `${block("CERTIFICATE")}\n${block("CERTIFICATE")}`,
    key: block("EC PRIVATE KEY"),
  });
});

// The page HTML is fixed at start; a public file changed on disk afterwards
// (a checkout moving under a running service) must not reach browsers, or the old
// HTML runs the new app.js and every handler is lost.
test("public files are served as they were when the app started", async () => {
  const path = new URL("../public/app.js", import.meta.url);
  const original = readFileSync(path, "utf8");
  const { app } = setUp();
  try {
    writeFileSync(path, "/* a newer version, written after start */");
    const served = await (await app.request("/app.js")).text();
    assert.equal(served, original);
  } finally {
    writeFileSync(path, original);
  }
});

// Publishing intent: other people's installs run other Infinitary versions, so a different protocol major is refused.
test("an Infinitary with another protocol major is named on the page and receives nothing else", async () => {
  const { app, post, sent, write } = setUp();
  write({ ...sampleState(), protocolVersion: "17.0.0" });
  const page = await app.request("/", { headers: { accept: "text/html" } });
  assert.equal(page.status, 502);
  assert.match(await page.text(), /protocol 17\.0\.0; infinitary-remote needs 16\.x/);
  const press = await post(`/cards/${ID}/act`, { action: "approve", version: "offer-1/life-1", answers: [] });
  assert.equal(((await press.json()) as { code: string }).code, "WRONG_PROTOCOL");
  assert.deepEqual([...new Set(sent().map((argv) => argv[1]))], ["inf:app:healthcheck"]);
});

test("a newer minor of the same protocol major is served", async () => {
  const { app, write } = setUp();
  write({ ...sampleState(), protocolVersion: "16.9.0" });
  assert.equal((await app.request("/")).status, 200);
});
