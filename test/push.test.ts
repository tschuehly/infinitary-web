import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, readFileSync, renameSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { Hono } from "hono";
import type { FailureEnv } from "../src/failure-log.ts";
import { liveFeed, type LiveEvent } from "../src/live.ts";
import { pushService } from "../src/push.ts";
import { seal } from "../src/web-push.ts";
import { cardMoments, cardNotice } from "../src/notices.ts";
import { axi, type Card } from "../src/axi.ts";
import { sampleState } from "./sample.ts";
import { setUp } from "./support/app.ts";
import { phone, receive } from "./support/push.ts";

// Approved phone notification plan: the full worked example from RFC 8291 §5, not a local round trip.
test("aes128gcm reproduces the Web Push example", () => {
  const record = seal(phone.keys, Buffer.from("When I grow up, I want to be a watermelon"),
    Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url"), Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url"));
  assert.equal(record.toString("base64url"), "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml" +
    "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" +
    "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
});

// Mac notification moments, including a card kept on stage, one away, and the explicit at-once choice.
test("only releases and answers are news, and seen updates are dropped", () => {
  const [route, note] = sampleState().cards;
  const observe = cardMoments();
  const kinds = (...cards: Card[]) => observe(cards).map(({ card, kind }) => `${card.id}:${kind}`);
  assert.deepEqual(kinds(route), []);
  assert.deepEqual(kinds({ ...route, body: "<p>New wording.</p>" }, { ...note, status: "streaming" }), []);
  assert.deepEqual(kinds({ ...route, awaiting: "answer", sentBackAt: route.createdAt }, note), ["card-2-note:card"]);
  assert.deepEqual(kinds(route, { ...note, awaiting: "answer" }), ["card-1-route:reply"]);
  assert.deepEqual(kinds(route, note), ["card-2-note:reply"]);
  assert.deepEqual(kinds({ ...route, awaiting: "answer" }, { ...note, ended: { line: "Closed." } }), []);
  assert.deepEqual(kinds({ ...route, currentUpdateSeen: true }, { ...note, currentUpdateSeen: true }), []);
  assert.deepEqual(kinds(route, note), []);
});

// The chosen lock-screen text uses the project's name, the Mac's prose block and the author's answer, not the controls.
test("notification words distinguish the gist, a saved merge and an answer after the captain", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-words-"));
  const { write } = setUp(undefined, folder.path);
  const state = sampleState();
  const route = state.cards[0];
  write({ ...state, threads: { [route.id]: [
    ...state.threads["card-1-route"], { who: "captain", text: "Does this need a tunnel?" },
    { who: "crewmate", text: "No. The local network works too." }, { who: "host", text: "Edited" },
    { who: "crewmate", revision: true, text: "Revised" },
  ] } });
  const source = axi(join(import.meta.dirname, "standin", "infinitary-axi.mjs"));
  const decision = await cardNotice(route, "card", state.board, source);
  assert.equal(decision.title, "Decision · infinitary-web");
  assert.equal(decision.body, `${route.title}\nA small TypeScript server on this Mac runs infinitary-axi for you.`);
  const answer = await cardNotice(route, "reply", state.board, source);
  assert.equal(answer.body, `${route.title}\nNo. The local network works too.`);
  assert.equal(answer.title, "Reply · infinitary-web");
  const board = { ...state.board, tasks: [{ ...state.board.tasks[0], title: "Keep the web page on the local network" }] };
  const merge = await cardNotice({ ...route, risk: {}, actions: [{ id: "merge", label: "Merge", effect: { kind: "merge" } }],
    body: `<h3>Why</h3><p>Background.</p><h3>What changed</h3><details>Internal</details><p>Added <b>LAN</b> access.${" Local network only.".repeat(40)}</p>` }, "card", board, source);
  assert.equal(merge.title, "Ready to merge · infinitary-web");
  assert.match(merge.body, /^Keep the web page on the local network\nAdded LAN access\.( Local network only\.)+( Local( network)?)?…$/);
  assert.ok(merge.body.length <= 600 && merge.body.length >= 592);
});

// Subscription changes have the same guards as a press. Secrets never enter a response or the failure log.
test("only authenticated phones get a signed encrypted test and 410 forgets only the expired phone", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "web-push-"));
  const requests: RequestInit[] = [];
  const options = { folder: dir.path, access: { tailnet: "test" }, request: async (_url: unknown, init?: RequestInit) => {
    requests.push(init!);
    return new Response(null, { status: requests.length === 1 ? 201 : 410 });
  } };
  const { post, app, logged, stop, token } = setUp(undefined, dir.path, "current", options);
  try {
    const publicPart = await (await app.request("/push/key")).json();
    assert.deepEqual(Object.keys(publicPart), ["key"]);
    const data = { ...publicPart, subscription: phone, moments: { card: true, reply: true, talk: false } };
    assert.equal((await post("/push/subscribe", data, { origin: "https://other.example" })).status, 403);
    assert.equal((await post("/push/subscribe", data, { "x-axr-token": "stale" })).status, 403);
    for (const sub of [{ ...phone, endpoint: "https://127.0.0.1/" }, { ...phone, keys: { ...phone.keys, auth: "short" } }])
      assert.equal((await post("/push/subscribe", { ...data, subscription: sub })).status, 400);
    assert.equal((await post("/push/subscribe", data)).status, 200);
    const other = { ...phone, endpoint: `${phone.endpoint}2` };
    assert.equal((await post("/push/subscribe", { ...data, subscription: other })).status, 200);
    for (const file of ["push.json", "vapid.pem"]) assert.equal(statSync(join(dir.path, file)).mode & 0o777, 0o600);
    assert.equal((await post("/push/test", phone)).status, 200);
    assert.equal(receive(requests[0], publicPart.key).kind, "test");
    assert.equal((await post("/push/test", phone)).status, 502);
    assert.deepEqual(await (await post("/push/status", phone)).json(), { moments: null });
    assert.deepEqual(await (await post("/push/status", other)).json(), { moments: data.moments });
    // A failed rename must not change what the phone sees, especially when it tries to revoke access.
    const path = join(dir.path, "push.json");
    renameSync(path, `${path}.saved`);
    mkdirSync(path);
    assert.equal((await post("/push/subscribe", { ...data, subscription: other, moments: { ...data.moments, card: false } })).status, 502);
    assert.deepEqual(await (await post("/push/status", other)).json(), { moments: data.moments });
    const result = await app.request("/push/subscribe", { method: "DELETE", body: JSON.stringify(other),
      headers: { host: "mac:8443", origin: "https://mac:8443", "x-axr-token": token, "content-type": "application/json" } });
    assert.equal(result.status, 502);
    assert.deepEqual(await (await post("/push/status", other)).json(), { moments: data.moments });
    assert.ok(!logged.join(" ").includes(phone.endpoint));
  } finally { stop(); }
});

// A read cancels the pending arrival. A subsequent unread edit is not itself a notification moment.
test("a watch sighting during a slow lookup cannot be undone by a later edit", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "web-lookup-"));
  const { cards: [route, note], board } = sampleState();
  const lookup = Promise.withResolvers<typeof board>();
  let cards: Card[] = [];
  const source = { ...axi(join(import.meta.dirname, "standin", "infinitary-axi.mjs")),
    cards: async () => cards, board: () => lookup.promise };
  const app = new Hono<FailureEnv>();
  const requests: RequestInit[] = [];
  let broadcast: (event: LiveEvent) => void;
  const service = pushService(app, {
    folder: dir.path, access: { tailnet: "test" }, request: async (_url, init) => {
      requests.push(init!);
      return new Response(null, { status: 201 });
    },
  }, () => "tailnet", { ...liveFeed(source), subscribe(listener) { broadcast = listener; return () => {}; } }, source, assert.fail);
  async function snapshot(...rows: Card[]) {
    cards = rows;
    broadcast("cards");
    await setImmediate();
  }
  try {
    const { key } = await (await app.request("/push/key")).json();
    const moments = { card: true, reply: true, talk: false };
    assert.equal((await app.request("/push/subscribe", { method: "POST", body: JSON.stringify({ key, moments, subscription: phone }) })).status, 200);
    await snapshot();
    await snapshot(route);
    await snapshot({ ...route, currentUpdateSeen: true });
    await snapshot({ ...route, currentUpdateId: "update-2" }, note);
    lookup.resolve(board);
    await setImmediate();
    assert.deepEqual(requests.map((request) => receive(request, key).id), [note.id]);
  } finally { service.stop(); }
});

// The at-once plan still checks for a sighting before sending. Only the matching web round counts as an answer.
test("with the page closed, drop a card read during lookup and notify for the unread card and web round only", async (t) => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "web-watch-"));
  const requests: RequestInit[] = [];
  const world = setUp(undefined, dir.path, undefined, {
    folder: dir.path, access: { tailnet: "test" }, request: async (_url, init) => {
      requests.push(init!);
      return new Response(null, { status: 201 });
    },
  });
  try {
    const sample = sampleState();
    const [route, note] = sample.cards;
    world.write({ ...sample, cards: [] });
    const { key } = await (await world.app.request("/push/key")).json();
    const moments = { card: true, reply: false, talk: true };
    assert.equal((await world.post("/push/subscribe", { key, moments, subscription: phone })).status, 200);
    const read = () => JSON.parse(readFileSync(world.file, "utf8"));
    const saved = () => JSON.parse(readFileSync(join(dir.path, "push.json"), "utf8"));
    await t.waitFor(() => assert.ok(world.sent().some((args) => args.includes("--after")) &&
      world.sent().filter((args) => args[1] === "inf:cards:list").length >= 2 &&
      world.sent().some((args) => args[1] === "inf:tasks:board")), { timeout: 5000 });
    world.write({ ...sample, revision: 1, cards: [{ ...note, currentUpdateId: "update-2" }],
      duringLookup: { id: note.id, currentUpdateSeen: true }, recordConversation: true });
    await t.waitFor(() => assert.ok(read().cards[0].currentUpdateSeen), { timeout: 5000 });
    for (const text of ["Which route is cheaper?", "Can we use the local network?"]) {
      assert.equal((await world.post("/say", { text })).status, 200);
      const { id, at } = read().rounds[0];
      await t.waitFor(() => assert.deepEqual(saved().pending, [{ id, at }]), { timeout: 5000 });
    }
    const state = read();
    assert.equal(requests.length, 0, "the note was read between the watch and dispatch");
    state.rounds[0].reply = { text: "Yes. Use the LAN address." };
    state.rounds.unshift({ kind: "message", through: "command", at: Date.now(), id: "a:6", you: "Build status?", reply: { text: "The build passed." } });
    world.write({ ...state, revision: state.revision + 1, events: [{ type: "firstmate_reply" }, null], cards: [...state.cards, route],
      duringLookup: { id: route.id, currentUpdateId: "update-3", body: "<p>The LAN address works.</p>" } });
    await t.waitFor(() => assert.ok(requests.length >= 2), { timeout: 6000 });
    const events = requests.map((one) => receive(one, key));
    assert.deepEqual(events.map((one) => one.kind).sort(), ["card", "talk"]);
    assert.equal(events.find((one) => one.kind === "talk").body, "Yes. Use the LAN address.");
    assert.equal(events.find((one) => one.kind === "card").body, `${route.title}\nThe LAN address works.`);
    assert.deepEqual(saved().pending, []);
    const headers = new Headers(requests[events.findIndex((one) => one.kind === "card")].headers);
    assert.deepEqual([headers.get("topic"), headers.get("urgency"), headers.get("ttl")], [route.id, "high", "86400"]);
  } finally { world.stop(); }
});
