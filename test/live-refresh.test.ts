import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { sampleState } from "./sample.ts";
import { setUp } from "./support/app.ts";

const script = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

// The phone often needed a reload after being offline; another page may keep the watch alive.
test("every joining stream receives cards and current talk even while a different stream watches", async (t) => {
  const world = setUp();
  async function stream() {
    const reader = (await world.app.request("/events")).body!.getReader();
    t.after(() => reader.cancel());
    return async (done: (text: string) => boolean) => {
      let text = "";
      const timeout = setTimeout(() => void reader.cancel(), 5000);
      try {
        while (!done(text)) {
          const chunk = await reader.read();
          assert.equal(chunk.done, false, `stream ended after: ${text}`);
          text += new TextDecoder().decode(chunk.value);
        }
        return text;
      } finally { clearTimeout(timeout); }
    };
  }
  const first = await stream();
  await first((text) => text.includes("event: work\n") && text.includes("event: talk\n"));
  const state = sampleState();
  world.write({ ...state, revision: 1, events: [null, { type: "firstmate_reply" }], busy: false,
    lastTurn: { ...state.lastTurn, reply: { text: "Newest cards now come first." } } });
  await first((text) => text.includes("event: cards\n") && text.includes('data-talk-reply="Newest cards now come first."'));
  const joined = await stream();
  const snapshot = await joined((text) => text.includes("event: cards\n") && text.includes("event: talk\n"));
  assert.match(snapshot, /data-talk-reply="Newest cards now come first\."/);
});

async function openPage() {
  const world = setUp();
  const html = await (await world.app.request("/")).text();
  const { window } = new JSDOM(html, { url: "https://mac:8443/", runScripts: "outside-only" });
  const listeners = new Map<string, (event?: { data?: string }) => unknown>();
  const paths: string[] = [];
  let postGate: Promise<void> | undefined;
  Object.assign(window, {
    fetch: async (path: string, init?: RequestInit) => {
      paths.push(path);
      if (path === "/say" && postGate) await postGate;
      return world.app.request(path, { ...init,
        headers: { host: "mac:8443", origin: "https://mac:8443", ...(init?.headers as Record<string, string>) } });
    },
    EventSource: class { addEventListener(name: string, callback: (event?: { data?: string }) => unknown) { listeners.set(name, callback); } },
  });
  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => window.document.querySelector<T>(sel)!;
  const waitFor = async (done: () => boolean) => {
    const deadline = Date.now() + 5000;
    while (!done()) {
      assert.ok(Date.now() < deadline, "phone page did not update");
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const emit = async (name: string, data?: string) => listeners.get(name)?.(data === undefined ? undefined : { data });
  const updateTalk = async () => emit("talk", await (await world.app.request("/talk/fragment")).text());
  window.eval(script);
  await waitFor(() => !$("#axr-talk").hidden);
  return { world, window, $, waitFor, paths, emit, updateTalk, holdPost: (gate: Promise<void>) => { postGate = gate; } };
}

// User report: the log must show a sent message immediately and then the server's copy.
test("the pending message appears before POST finishes and a new server round replaces it exactly once", async (t) => {
  const { world, window, $, waitFor, updateTalk, holdPost } = await openPage();
  t.after(() => window.close());
  const state = sampleState();
  const words = state.lastTurn.you;
  const old = { ...state.lastTurn, askId: "round-3" };
  world.write({ ...state, lastTurn: old });
  await updateTalk();
  let release!: () => void;
  holdPost(new Promise<void>((resolve) => { release = resolve; }));
  const field = $<HTMLTextAreaElement>("#axr-message textarea");
  field.value = words;
  $("#axr-message .send").click();
  assert.equal($("#axr-talk-preview").textContent, words);
  assert.equal($("#axr-talk-rounds .pending .you").textContent, words);
  assert.deepEqual(world.changes(), []);
  await updateTalk();
  assert.equal($("#axr-talk-rounds .pending .you").textContent, words);
  release();
  await waitFor(() => field.value === "");
  world.write({ ...state, busy: false, lastTurn: { askId: "round-4", you: words, previous: old, reply: { text: "Newest cards now come first." } } });
  await updateTalk();
  assert.equal(window.document.querySelectorAll("#axr-talk-rounds .pending").length, 0);
  assert.equal($("#axr-talk-preview").textContent, "Newest cards now come first.");
  assert.equal(window.document.querySelectorAll('#axr-talk-rounds [data-talk-id="round-4"]').length, 1);
  assert.equal(world.changes().filter((call) => call[0] === "say").length, 1);
});

// User report: the page is laggy. A card-list invalidation with no changes must not fetch a pager or thread.
test("an unchanged card event only reads the card list and leaves its pager and answer untouched", async (t) => {
  const { window, $, paths, emit } = await openPage();
  t.after(() => window.close());
  const pick = $<HTMLInputElement>('.card input[type="radio"]');
  pick.click();
  const pager = $("#axr-pager");
  const records: MutationRecord[] = [];
  const observer = new window.MutationObserver((batch) => records.push(...batch));
  observer.observe(pager, { subtree: true, childList: true, attributes: true });
  const before = paths.length;
  await emit("cards");
  assert.deepEqual(paths.slice(before), ["/home"]);
  assert.deepEqual(records, []);
  assert.equal(pick.checked, true);
  assert.equal(pick, $('.card input[type="radio"]'));
  observer.disconnect();
});

// User report: a phone coming back online must pick up cards and replies missed during its gap.
test("coming online catches up even when the old stream did not reconnect", async (t) => {
  const { world, window, $, waitFor, emit } = await openPage();
  t.after(() => window.close());
  const state = sampleState();
  world.write({ ...state, cards: [] });
  await emit("cards");
  assert.equal($("#axr-empty").hidden, false);
  window.dispatchEvent(new window.Event("offline"));
  world.write({ ...state, busy: false, lastTurn: { ...state.lastTurn, reply: { text: "Newest cards now come first." } } });
  window.dispatchEvent(new window.Event("online"));
  await waitFor(() => $("#axr-stage .card")?.dataset.axrId === "card-1-route" && $("#axr-talk-preview").textContent === "Newest cards now come first.");
  assert.equal($("#axr-empty").hidden, true);
  assert.equal($("#axr-reach").hidden, true);
});

// User report: confirmations should be compact and disappear after a few seconds.
test("Got it disappears on its own", async (t) => {
  const { world, window, $, emit, waitFor } = await openPage();
  t.after(() => window.close());
  const state = sampleState();
  world.write({ ...state, cards: [state.cards[1]] });
  await emit("cards");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  $("[data-axr-done]").click();
  await waitFor(() => $("#axr-status").textContent === "Pressed: Got it");
  assert.equal($("#axr-status").hidden, false);
  assert.equal($("#axr-status").classList.contains("confirmation"), true);
  t.mock.timers.tick(3000);
  assert.equal($("#axr-status").textContent, "");
});

// Phone delay report: the next card showed 616 ms after a tap because the page fetched the list and the card after the press.
test("a confirmed press shows the card read ahead without waiting for the card list", async (t) => {
  const { window, $, paths, waitFor } = await openPage();
  t.after(() => window.close());
  await waitFor(() => paths.includes("/cards/card-2-note/fragment"));
  const send = window.fetch;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  Object.assign(window, { fetch: async (path: string, init?: RequestInit) => (path === "/home" ? (await held, send(path, init)) : send(path, init)) });
  const before = paths.length;
  $<HTMLButtonElement>('.card [data-axr-act="save-defer"]').click();
  await waitFor(() => $("#axr-stage .card")?.dataset.axrId === "card-2-note");
  // The card read ahead may have new thread lines, so showing it reads its thread, which nothing waits on.
  assert.deepEqual(paths.slice(before), ["/cards/card-1-route/act", "/cards/card-2-note/thread"]);
  release();
  await waitFor(() => paths.includes("/home"));
  assert.equal($("#axr-stage .card").dataset.axrId, "card-2-note");
});

// User request: "Everything should be hot swapped": a restarted server's page needs the new key and code first, and a board change alone must reach the page.
test("the event stream opens with the page key and code, and a board push on its own says work", async (t) => {
  const world = setUp(undefined, undefined, "code-x");
  const reader = (await world.app.request("/events")).body!.getReader();
  t.after(() => reader.cancel());
  const until = async (done: (text: string) => boolean) => {
    let text = "";
    const timeout = setTimeout(() => void reader.cancel(), 5000);
    try {
      while (!done(text)) {
        const chunk = await reader.read();
        assert.equal(chunk.done, false, `stream ended after: ${text}`);
        text += new TextDecoder().decode(chunk.value);
      }
      return text;
    } finally { clearTimeout(timeout); }
  };
  const opening = await until((text) => text.includes("event: work\n") && text.includes("event: talk\n"));
  assert.ok(opening.startsWith("event: page\n"), "the page key is the first message");
  assert.equal(opening.split("\n")[1], `data: ${JSON.stringify({ token: world.token, code: "code-x" })}`);
  assert.deepEqual(await (await world.app.request("/page")).json(), { token: world.token, code: "code-x" });
  assert.ok(world.sent().some((argv) => argv[0] === "watch" && argv[argv.indexOf("--only") + 1] === "cards,activity,tasks"), "the watch asks for the board's group");

  world.write({ ...sampleState(), revision: 1, channels: ["inf:tasks:delta"] });
  const after = await until((text) => text.includes("event: work\n"));
  assert.ok(!after.includes("event: cards\n") && !after.includes("event: talk\n"), `only work: ${after}`);
});
