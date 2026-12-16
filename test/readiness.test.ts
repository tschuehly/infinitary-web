// Web refusal report: a first offer must wait for the Mac's release, unlike a thread with a reply stamp.
import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { sampleState } from "./sample.ts";
import { listen, setUp } from "./support/app.ts";

const state = sampleState();
const [plan, note] = state.cards;
const waiting = { ...plan, awaiting: "close-out" };
const path = `/cards/${plan!.id}`;

test("only released cards and active threads appear on Home, aside, conversation and direct links", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-readiness-"));
  const { app, write } = setUp(undefined, folder.path);
  const active = { ...note, awaiting: "answer", sentBackAt: 0 };
  const aside = { ...active, id: "build-report", minimized: true, awaiting: "close-out", sentBackAt: note!.createdAt };
  write({ ...state, cards: [waiting, active, aside, { ...waiting, id: "old-plan", minimized: true, awaiting: "answer" }] });
  const page = JSDOM.fragment(await (await app.request("/")).text());
  assert.equal(page.querySelector(".card")?.getAttribute("data-axr-id"), note!.id);
  assert.ok(page.querySelector("[data-axr-done]"));
  const home = await (await app.request("/home")).json() as Record<string, { id: string }[]>;
  assert.deepEqual(home.cards!.map((row) => row.id), [note!.id]);
  assert.deepEqual(home.aside!.map((row) => row.id), [aside.id]);
  const conversation = JSDOM.fragment(await (await app.request("/fragments/conversation?segment=cards")).text());
  assert.deepEqual([...conversation.querySelectorAll("[data-open-card]")].map((row) => row.getAttribute("data-open-card")), [note!.id, aside.id]);
  // A stale link should disappear into Home. A fragment must never substitute another card's form or thread.
  const link = await app.request(path);
  assert.equal(link.status, 302);
  assert.equal(link.headers.get("location"), "/");
  assert.equal((await app.request(`/cards/${note!.id}`)).status, 200);
  for (const suffix of ["/fragment", "/thread"]) {
    assert.equal((await app.request(path + suffix)).status, 404, suffix);
    assert.equal((await app.request(`/cards/${note!.id}${suffix}`)).status, 200, suffix);
  }
});

test("an unreleased decision, note, reply or aside reaches no command, and release enables that exact offer", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-readiness-"));
  const { post, write, changes } = setUp(undefined, folder.path);
  write({ ...state, cards: [waiting, { ...note, awaiting: "close-out" }] });
  const decision = { version: "offer-1/life-1", action: "save-defer" };
  for (const [route, body] of [
    [`${path}/act`, decision],
    [`${path}/aside`, { aside: true }],
    [`${path}/reply`, { text: "Could we use both routes?" }],
    [`/cards/${note!.id}/done`, { version: "offer-2/life-2", text: "" }],
  ] as const) assert.equal((await post(route, body)).ok, false, route);
  assert.deepEqual(changes(), []);
  write(state);
  assert.equal((await post(`${path}/act`, decision)).status, 200);
  assert.deepEqual(changes().map((args) => args.slice(0, 2)), [["card", "act"]]);
});

// A message's visible card is optional context. A reply is addressed to one opening, never to the next one.
test("before the watch catches up, closed context drops from words and files and a reply cannot go to a replacement", async (t) => {
  const folder = mkdtempDisposableSync(join(tmpdir(), "web-readiness-"));
  const { app, post, write, inputs, changes } = setUp(undefined, folder.path);
  const stream = await listen(app, (stop) => t.after(async () => { await stop(); folder[Symbol.dispose](); }));
  await stream.until("work");
  await app.request("/home");
  const message = { text: "Check the build", card: plan!.id, version: "offer-1/life-1" };
  write({ ...state, cards: [note] });
  assert.equal((await post("/say", message)).status, 200);
  assert.deepEqual(changes(), [["say", "--json", "--", message.text]]);
  write({ ...state, cards: [{ ...plan, offerId: "offer-3", lifecycleId: "life-3" }] });
  const notes = readFileSync(new URL("fixtures/notes.md", import.meta.url));
  const attachments = [{ name: "notes.md", data: notes.toString("base64") }];
  assert.equal((await post("/say", { ...message, attachments })).status, 200);
  assert.deepEqual(inputs().find((one) => one.channel === "inf:converse")?.values,
    [{ text: message.text, files: [{ name: "notes.md", text: notes.toString() }] }]);
  assert.equal((await post(`${path}/reply`, { version: message.version, text: "Keep the first option" })).ok, false);
  assert.equal(changes().length, 2);
});

// Closed links must leave the page on Home even if a different tab keeps the old list warm.
test("a closed link goes straight to empty Home before the watch catches up", async (t) => {
  const folder = mkdtempDisposableSync(join(tmpdir(), "web-readiness-"));
  const { app, write } = setUp(undefined, folder.path);
  const stream = await listen(app, (stop) => t.after(async () => { await stop(); folder[Symbol.dispose](); }));
  await stream.until("work");
  assert.equal((await app.request(path)).status, 200);
  write({ ...state, cards: [] });
  const link = await app.request(path);
  assert.equal(link.status, 302);
  assert.equal(link.headers.get("location"), "/");
  const home = JSDOM.fragment(await (await app.request(link.headers.get("location")!)).text());
  assert.ok(home.querySelector("#axr-empty:not([hidden])"));
  assert.equal(home.querySelector("#axr-stage .card"), null);
});
