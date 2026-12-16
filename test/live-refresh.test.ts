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

async function openPage(path = "/") {
  const world = setUp();
  const html = await (await world.app.request(path)).text();
  const { window } = new JSDOM(html, { url: `https://mac:8443${path}`, runScripts: "outside-only" });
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

// Web refusals: release arrives live, and a reply stamp keeps the thread on stage while its author answers.
test("a waiting card appears on release without a reload and keeps its thread during a revision", async (t) => {
  const { world, window, $, emit, waitFor } = await openPage();
  t.after(() => window.close());
  const state = sampleState();
  const first = state.cards[0]!;
  world.write({ ...state, cards: [{ ...first, awaiting: "close-out" }] });
  await emit("cards");
  assert.equal($("#axr-empty").hidden, false);
  assert.equal($("#axr-stage .card"), null);
  world.write({ ...state, cards: [first] });
  await emit("cards");
  assert.equal($("#axr-stage h1").textContent, first.title);
  const field = $<HTMLTextAreaElement>("[data-axr-reply] textarea");
  field.value = "Will that work on a tablet?";
  field.focus();
  const active = { ...first, awaiting: "answer", sentBackAt: first.createdAt };
  world.write({ ...state, cards: [active] });
  await emit("cards");
  world.write({ ...state, cards: [{ ...active, awaiting: "close-out", offerId: "offer-3", title: "Revised routes" }] });
  await emit("cards");
  assert.equal($("#axr-stage h1").textContent, "Revised routes");
  assert.equal(window.document.activeElement, field);
  assert.equal(field.value, "Will that work on a tablet?");
  $("[data-axr-reply] .send").click();
  await waitFor(() => !field.value);
  assert.deepEqual(world.changes(), [["card", "reply", "--json", "--", first.id, "Will that work on a tablet?"]]);
});

// Web refusals: keep a withdrawn draft, but neither a button nor Enter can send it anywhere.
test("withdrawal leaves picks and words, no card commands, and a new message with no card context", async (t) => {
  const { world, window, $, waitFor, emit, paths } = await openPage();
  t.after(() => window.close());
  window.matchMedia = (query) => ({ matches: query === "(pointer: fine)" }) as MediaQueryList;
  const pick = $<HTMLInputElement>('.card input[name="route"]');
  pick.click();
  const field = $<HTMLTextAreaElement>("[data-axr-reply] textarea");
  field.value = "Use the route we discussed";
  field.focus();
  const buttons = ["[data-axr-aside]", "[data-axr-act=save-defer]", "[data-axr-reply] .send"].map((s) => $<HTMLButtonElement>(s));
  const state = sampleState();
  world.write({ ...state, cards: [] });
  await emit("cards");
  await emit("closed");
  await emit("cards");
  assert.equal($("#axr-stage .card"), null);
  assert.equal($("#axr-empty").hidden, false);
  assert.equal($("#axr-status").hidden, true);
  assert.equal($(".saved-draft input[name=route]"), pick);
  assert.equal(pick.checked, true);
  assert.equal(field.isConnected, true);
  assert.equal(field.value, "Use the route we discussed");
  const before = paths.length;
  for (const button of buttons) {
    assert.ok(!button.isConnected || button.disabled || button.closest("[hidden]"), button.outerHTML);
    button.click();
  }
  field.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  assert.deepEqual(paths.slice(before), []);
  const message = $<HTMLTextAreaElement>("#axr-message textarea");
  const send = window.fetch;
  const posts: unknown[] = [];
  window.fetch = (input, init) => {
    if (init?.method === "POST") posts.push(JSON.parse(String(init.body)));
    return send(input, init);
  };
  message.value = "Check the latest build";
  $("#axr-message .send").click();
  await waitFor(() => !message.value);
  assert.deepEqual(posts, [{ text: "Check the latest build" }]);
  assert.deepEqual(world.changes(), [["say", "--json", "--", "Check the latest build"]]);
  assert.equal(field.value, "Use the route we discussed");
  $(".saved-draft .choice").click();
  assert.equal(field.isConnected, false);
  assert.equal(world.changes().length, 1);
});

// A card that leaves while its phone thread is open must give way without a tap, not take the reply with it.
test("a withdrawn phone thread gives way to the next card and keeps the original draft separate", async (t) => {
  const state = sampleState();
  const { world, window, $, emit } = await openPage(`/cards/${state.cards[0]!.id}`);
  t.after(() => window.close());
  $(".thread-open").click();
  const field = $<HTMLTextAreaElement>("#axr-stage [data-axr-reply] textarea");
  field.focus();
  field.value = "Can we use the tablet too?";
  world.write({ ...state, cards: [state.cards[1]] });
  await emit("cards");
  assert.equal($("#axr-stage h1").textContent, state.cards[1]!.title);
  assert.equal($("#axr-stage [data-thread=open]"), null);
  assert.equal(window.location.pathname, "/");
  assert.equal($("#axr-status").hidden, true);
  assert.equal($<HTMLTextAreaElement>("#axr-stage [data-axr-reply] textarea").value, "");
  assert.equal($(".saved-draft textarea"), field);
  assert.equal(field.value, "Can we use the tablet too?");
  assert.deepEqual(world.changes(), []);
});

// A stale send can discover the withdrawal before a live update. Never turn it into a reply on the next card.
test("a reply to a just-closed card brings up the next card without replaying the draft", async (t) => {
  const { world, window, $, waitFor } = await openPage();
  t.after(() => window.close());
  const state = sampleState();
  const field = $<HTMLTextAreaElement>("[data-axr-reply] textarea");
  field.value = "Keep the first option";
  world.write({ ...state, cards: [state.cards[1]] });
  $("[data-axr-reply] .send").click();
  await waitFor(() => Boolean($(".saved-draft")) || !$("#axr-status").hidden);
  assert.equal($("#axr-status").hidden, true);
  await waitFor(() => $("#axr-stage h1")?.textContent === state.cards[1]!.title);
  assert.equal($(".saved-draft textarea"), field);
  await waitFor(() => !$(".saved-draft [data-sending]"));
  assert.match($(".saved-draft summary").textContent, /closed.*reply not sent/i);
  assert.equal(field.value, "Keep the first option");
  assert.deepEqual(world.changes(), []);
});

// The last thread read can race a withdrawal. Home, not an error screen, should replace the closed thread.
test("a missing thread returns to Home without overwriting the user's message", async (t) => {
  const { world, window, $, emit } = await openPage();
  t.after(() => window.close());
  const message = $<HTMLTextAreaElement>("#axr-message textarea");
  message.value = "Check the latest build";
  message.focus();
  world.write({ ...sampleState(), cards: [] });
  await emit("thread");
  assert.equal($("#axr-stage .card"), null);
  assert.equal($("#axr-empty").hidden, false);
  assert.equal($("#axr-status").hidden, true);
  assert.equal(window.document.activeElement, message);
  assert.equal(message.value, "Check the latest build");
  assert.deepEqual(world.changes(), []);
});

// A lost submission may already have arrived. Neither a refresh nor a new opening may replay the old reply.
test("an uncertain reply stays unsent locally and never follows a reopened card", async (t) => {
  const { world, window, $, waitFor, emit } = await openPage();
  t.after(() => window.close());
  const reply = $<HTMLTextAreaElement>("[data-axr-reply] textarea");
  reply.value = "Would the first option work on the tablet?";
  const fetch = window.fetch;
  window.fetch = async (input, init) => {
    const result = await fetch(input, init);
    if (init?.method === "POST") throw new TypeError("Connection lost after delivery");
    return result;
  };
  $("[data-axr-reply] .send").click();
  await waitFor(() => $("#axr-status").textContent.includes("Check there"));
  const state = sampleState();
  world.write({ ...state, cards: [{ ...state.cards[0], offerId: "offer-3", lifecycleId: "life-3", title: "A different plan" }] });
  await emit("cards");
  assert.equal($("#axr-stage h1").textContent, "A different plan");
  assert.equal($<HTMLTextAreaElement>("#axr-stage [data-axr-reply] textarea").value, "");
  assert.equal(reply.isConnected, true);
  assert.equal(reply.value, "Would the first option work on the tablet?");
  assert.deepEqual(world.changes(), [["card", "reply", "--json", "--", state.cards[0]!.id, reply.value]]);
});

// Web refusal report: a thread can disappear between accepting the reply and fetching the new line.
test("reply feedback survives a missing thread and expires after three seconds", async (t) => {
  const { world, window, $, waitFor, emit } = await openPage();
  t.after(() => window.close());
  const fetch = window.fetch;
  window.fetch = (input, init) => String(input).endsWith("/thread")
    ? Promise.resolve(new Response("Not Found", { status: 404 })) : fetch(input, init);
  const status = $("#axr-status");
  await emit("thread");
  assert.equal(status.hidden, true, "a background read is not a refused submission");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const reply = $<HTMLTextAreaElement>("[data-axr-reply] textarea");
  reply.value = "Would this work on a tablet?";
  $("[data-axr-reply] .send").click();
  await waitFor(() => !reply.value);
  await emit("thread");
  assert.deepEqual(world.changes().map((args) => args.slice(0, 2)), [["card", "reply"]]);
  t.mock.timers.tick(2999);
  assert.equal(status.textContent, "Reply sent.");
  t.mock.timers.tick(1);
  assert.equal(status.hidden, true);
});

// Web refusal report: the confirmation belongs to the write, not the subsequent card-list read.
test("press feedback survives a refused Home refresh without another press", async (t) => {
  const { window, world, $, waitFor } = await openPage();
  t.after(() => window.close());
  const fetch = window.fetch;
  window.fetch = (input, init) => input === "/home"
    ? Promise.resolve(Response.json({ code: "REFUSED", error: "The list is unavailable." }, { status: 502 })) : fetch(input, init);
  const card = $(".card");
  $("[data-axr-act=save-defer]").click();
  await waitFor(() => !card.dataset.pressing);
  assert.equal($("#axr-status").textContent, "Pressed: Save and defer");
  assert.deepEqual(world.changes().map((args) => args.slice(0, 2)), [["card", "act"]]);
});

// The Mac's CardChoiceUnavailableError("not-ready") refuses an unchanged offer. A failed read is not evidence of a revision either.
for (const online of [true, false]) {
  test(`unchanged press feedback keeps the actual reason when the list ${online ? "loads" : "fails"}`, async (t) => {
    const { window, $, waitFor, emit } = await openPage();
    t.after(() => window.close());
    const fetch = window.fetch;
    const reason = "This choice is not ready. Wait for the card to return.";
    const posts: string[] = [];
    window.fetch = async (input, init) => {
      if (init?.method === "POST") {
        posts.push(String(input));
        return Response.json({ code: "REFUSED", error: reason }, { status: 502 });
      }
      if (input === "/home" && !online) return new Response("Bad Gateway", { status: 502 });
      return fetch(input, init);
    };
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const card = $(".card");
    $("[data-axr-act=save-defer]").click();
    await waitFor(() => !card.dataset.pressing);
    await emit("cards");
    t.mock.timers.tick(4000);
    assert.equal($("#axr-status").textContent, reason);
    assert.equal($("#axr-status").hidden, false);
    assert.deepEqual(posts, ["/cards/card-1-route/act"]);
  });
}

// A live revision may arrive before the refused press returns. Only another offer in the same opening can be pressed again.
for (const reopened of [false, true]) {
  test(`revision feedback ${reopened ? "does not invite a tap on a replacement" : "applies only to the revised card"}`, async (t) => {
    const { window, world, $, waitFor, emit } = await openPage();
    t.after(() => window.close());
    const state = sampleState();
    const card = $(".card");
    const fetch = window.fetch;
    window.fetch = async (input, init) => {
      const response = await fetch(input, init);
      if (init?.method === "POST") await emit("cards");
      return response;
    };
    const next = reopened ? { lifecycleId: "life-3", title: "A different plan" } : { title: "Revised routes" };
    world.write({ ...state, cards: [{ ...state.cards[0], offerId: "offer-3", ...next }, state.cards[1]] });
    $("[data-axr-act=save-defer]").click();
    await waitFor(() => !card.dataset.pressing);
    assert.equal($(".card h1").textContent, next.title);
    if (reopened) {
      assert.match($("#axr-status").textContent, /closed/i);
      assert.doesNotMatch($("#axr-status").textContent, /press again/i);
      assert.deepEqual(world.changes(), []);
    } else {
      assert.match($("#axr-status").textContent, /press again/i);
      $('[data-page="1"]').click();
      await waitFor(() => $(".card h1").textContent === state.cards[1]!.title);
      assert.equal($("#axr-status").hidden, true);
      assert.equal(world.changes().length, 1);
    }
  });
}

// A withdrawal should still move on without a blocking screen. A failed tap, unlike a passive withdrawal, needs a reason.
test("unavailable press feedback distinguishes a waiting choice from a closed list note", async (t) => {
  const { window, world, $, waitFor } = await openPage();
  t.after(() => window.close());
  const state = sampleState();
  const card = $(".card");
  $("#axr-list-switch").click();
  world.write({ ...state, cards: [state.cards[0]] });
  $("[data-row-done]").click();
  await waitFor(() => $("#axr-list").hidden === true);
  assert.match($("#axr-status").textContent, /closed/i);
  world.write({ ...state, cards: [{ ...state.cards[0], awaiting: "close-out" }] });
  $("[data-axr-act=save-defer]").click();
  await waitFor(() => !card.dataset.pressing);
  assert.match($("#axr-status").textContent, /not ready|unavailable|not available/i);
  assert.equal($("#axr-empty").hidden, false);
  assert.deepEqual(world.changes(), []);
});

// A refusal at the access gate is not a choice refusal, nor a page-key challenge.
for (const status of [401, 403]) {
  test(`access feedback identifies a ${status} without retrying or losing the message`, async (t) => {
    const { window, $, waitFor, emit } = await openPage();
    t.after(() => window.close());
    const capsule = $("#axr-message");
    const field = $<HTMLTextAreaElement>("#axr-message textarea");
    const words = "Check the tablet build too.";
    field.value = words;
    const posts: string[] = [];
    const fetch = window.fetch;
    window.fetch = async (input, init) => {
      if (init?.method !== "POST" && input !== "/talk/fragment") return fetch(input, init);
      if (init?.method === "POST") posts.push(String(input));
      return new Response("Refused: access denied.", { status });
    };
    $("#axr-message .send").click();
    await waitFor(() => !capsule.dataset.sending);
    const reason = $("#axr-status").textContent;
    assert.match(reason, status === 401 ? /sign in/i : /access/i);
    await emit("talk");
    assert.equal($("#axr-status").textContent, reason);
    assert.equal(field.value, words);
    assert.deepEqual(posts, ["/say"]);
  });
}

// A proxy can lose the response body after delivery. Only the server's 403 STALE_PAGE allows a page-key retry.
for (const failure of ["empty response", "gateway error", "untrusted stale code"]) {
  test(`uncertain message feedback keeps the draft after delivery and ${failure}`, async (t) => {
    const { window, world, $, waitFor, emit } = await openPage();
    t.after(() => window.close());
    const fetch = window.fetch;
    window.fetch = async (input, init) => {
      const answer = await fetch(input, init);
      if (init?.method !== "POST") return answer;
      if (failure === "empty response") return new Response("");
      if (failure === "gateway error") return new Response("Bad Gateway", { status: 502 });
      return Response.json({ code: "STALE_PAGE", error: "This page is old." }, { status: 502 });
    };
    const field = $<HTMLTextAreaElement>("#axr-message textarea");
    const words = "Check the tablet build too.";
    field.value = words;
    $("#axr-message .send").click();
    await waitFor(() => !$("#axr-message").dataset.sending);
    await emit("cards");
    assert.deepEqual(world.changes(), [["say", "--card", "card-1-route", "--json", "--", words]]);
    assert.equal(field.value, words);
    assert.match($("#axr-status").textContent, /Check there/);
    assert.equal($("#axr-talk-rounds .pending"), null);
  });
}

// A rejected page key is safe to retry only once the page actually has a replacement key.
test("expired key feedback explains a failed key refresh and never repeats the message", async (t) => {
  const { window, world, $, waitFor } = await openPage();
  t.after(() => window.close());
  const fetch = window.fetch;
  const requests: string[] = [];
  window.fetch = (input, init) => {
    if (input === "/page") {
      requests.push(String(input));
      return Promise.resolve(new Response("Bad Gateway", { status: 502 }));
    }
    if (init?.method !== "POST") return fetch(input, init);
    requests.push(String(input));
    return fetch(input, { ...init, headers: { ...init.headers, "x-axr-token": "old" } });
  };
  const field = $<HTMLTextAreaElement>("#axr-message textarea");
  field.value = "Check the latest build";
  $("#axr-message .send").click();
  await waitFor(() => !$("#axr-message").dataset.sending);
  assert.deepEqual(requests, ["/say", "/page"]);
  assert.deepEqual(world.changes(), []);
  assert.match($("#axr-status").textContent, /nothing was sent/i);
  assert.equal(field.value, "Check the latest build");
});

// A later reply may finish while a refused press waits for its list. That read must not overwrite the reply either.
test("late refusal feedback cannot replace a newer reply confirmation", async (t) => {
  const { window, $, waitFor } = await openPage();
  t.after(() => window.close());
  const fetch = window.fetch;
  const held = Promise.withResolvers<void>();
  let reading = false;
  window.fetch = async (input, init) => {
    if (String(input).endsWith("/act"))
      return Response.json({ code: "REFUSED", error: "This choice is not ready. Wait for the card to return." }, { status: 502 });
    if (input === "/home") {
      reading = true;
      await held.promise;
    }
    return fetch(input, init);
  };
  const card = $(".card");
  $("[data-axr-act=save-defer]").click();
  await waitFor(() => reading);
  const field = $<HTMLTextAreaElement>("[data-axr-reply] textarea");
  field.value = "Is the first route still available?";
  $("[data-axr-reply] .send").click();
  await waitFor(() => !field.value);
  held.resolve();
  await waitFor(() => !card.dataset.pressing);
  assert.equal($("#axr-status").textContent, "Reply sent.");
});
