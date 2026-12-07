/**
 * The pager follows the Mac's stack: the card order stays put and new cards go last. On the Mac an arrival waits,
 * unread, without displacing the shown card, unless it declares it holds its place; a card
 * that leaves gives the stage to the first unread card, else the nearest after it, else the
 * nearest before it. A dot on the arrow still marks where unread cards wait.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { sampleState } from "./sample.ts";
import { setUp } from "./support/app.ts";

const script = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

type Situation = {
  was: string[];
  known: string[];
  now: string[];
  shown: string | undefined;
  answering: boolean;
  unread: string[];
  holding: string[];
};

/** The page's own function, from the script as it is served; with no page there is nothing to wire. */
function nextShown(): (situation: Situation) => string | undefined {
  const context = { document: { querySelector: () => ({ content: "" }), getElementById: () => null } };
  return runInNewContext(`${script}\nnextShown;`, context);
}

test("for every small list change, the shown card stays unless it left or an arrival holds its place", () => {
  const next = nextShown();
  const subsets = <T>(all: T[]): T[][] => all.reduce<T[][]>((out, one) => [...out, ...out.map((set) => [...set, one])], [[]]);
  const wrong: Situation[] = [];
  let cases = 0;
  // Up to four cards before, any of them aside; any of them leaving; up to two arriving, last.
  for (let size = 0; size <= 4; size++) {
    const all = ["a", "b", "c", "d"].slice(0, size);
    for (const aside of subsets(all)) {
      const was = all.filter((id) => !aside.includes(id));
      for (const kept of subsets(was))
        for (const arrived of [[], ["x"], ["x", "y"]]) {
          const now = [...kept, ...arrived];
          // Arrivals are unread; a card kept from before may be unread too.
          for (const unread of [arrived, ...kept.slice(-1).map((id) => [id, ...arrived])])
            for (const holding of [[], ...arrived.slice(-1).map((id) => [id])])
              for (const shown of was.length ? was : [undefined])
                for (const answering of shown ? [false, true] : [false]) {
                  const situation = { was, known: all, now, shown, answering, unread, holding };
                  // The rule, worked out apart from the page's own steps.
                  let expected: string | undefined;
                  if (answering) expected = shown;
                  else if (holding.length) expected = holding[0];
                  else if (shown && kept.includes(shown)) expected = shown;
                  else {
                    const firstUnread = now.find((id) => unread.includes(id));
                    const at = shown ? was.indexOf(shown) : 0;
                    const after = was.slice(at + 1).find((id) => kept.includes(id));
                    const before = was.slice(0, at).reverse().find((id) => kept.includes(id));
                    expected = firstUnread ?? after ?? before ?? now[0];
                  }
                  cases++;
                  if (next(situation) !== expected) wrong.push(situation);
                }
        }
    }
  }
  assert.ok(cases > 1_719, `${cases} cases`);
  assert.deepEqual(wrong.slice(0, 5), []);
});

/** The served page and script in a DOM, against the app and the stand-in. */
async function openPage() {
  const world = setUp();
  const html = await (await world.app.request("/", { headers: { accept: "text/html" } })).text();
  const dom = new JSDOM(html, { url: "https://mac:8443/", runScripts: "outside-only" });
  const { window } = dom;
  const heard = new Map<string, () => void>();
  Object.assign(window, {
    // A browser sends these two itself; the app refuses a change without them.
    fetch: (path: string, init?: RequestInit) =>
      world.app.request(path, {
        ...init,
        headers: { host: "mac:8443", origin: "https://mac:8443", ...(init?.headers as Record<string, string>) },
      }),
    EventSource: class {
      addEventListener(name: string, listener: () => void) {
        heard.set(name, listener);
      }
    },
  });
  window.eval(script);
  const $ = (selector: string) => window.document.querySelector<HTMLElement>(selector);
  const until = async (done: () => boolean) => {
    const from = Date.now();
    while (!done()) {
      assert.ok(Date.now() - from < 5000, "the page did not change");
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const arrive = () => {
    const [plan, note] = sampleState().cards;
    const card = { ...note!, id: "card-3-new", title: "Pick a release date", offerId: "offer-3", lifecycleId: "life-3", createdAt: 1796510000000 };
    world.write({ ...sampleState(), cards: [plan, note, card] });
    changed();
  };
  const changed = () => heard.get("cards")!();
  const shown = () => $("#axr-stage .card")?.dataset.axrId;
  const talkChanged = () => heard.get("talk")!();
  return { window, $, until, arrive, changed, shown, talkChanged, ...world };
}

test("a card that arrives while one is being answered waits last behind a dot on the arrow, and the picks stay", async () => {
  const { window, $, until, arrive, shown } = await openPage();
  const pick = $("#axr-stage input[type=radio]") as HTMLInputElement;
  pick.click();
  arrive();
  await until(() => !$("#axr-pager .dot")!.hidden);
  assert.equal(shown(), "card-1-route");
  // The new card is last, after the shown one, so the dot sits on the next arrow.
  assert.equal($("#axr-pager .dot")!.parentElement!.dataset.page, "1");
  $('#axr-pager [data-page="1"]')!.click();
  await until(() => shown() === "card-2-note");
  $('#axr-pager [data-page="1"]')!.click();
  await until(() => shown() === "card-3-new");
  $('#axr-pager [data-page="-1"]')!.click();
  $('#axr-pager [data-page="-1"]')!.click();
  await until(() => shown() === "card-1-route");
  assert.equal(($("#axr-stage input[type=radio]") as HTMLInputElement).checked, true);
  window.close();
});

// Asked for: "In the web app the card order is always changed. should match desktop behaviour add new cards last".
test("a new card goes last in the pager and the list, and a revised card and the shown card keep their places", async (t) => {
  const { window, $, until, write, changed, shown } = await openPage();
  t.after(() => window.close());
  const count = () => $("#axr-list-switch")!.textContent;
  const rows = () => [...window.document.querySelectorAll<HTMLElement>("#axr-list > .row")].map((row) => row.dataset.row);
  $('#axr-pager [data-page="1"]')!.click();
  await until(() => shown() === "card-2-note");
  assert.equal(count(), "2/2");

  // A card arrives while the plan card is revised: a new offer, its creation time kept.
  const [plan, note] = sampleState().cards;
  const arrived = { ...note!, id: "card-3-new", title: "Pick a release date", offerId: "offer-3", lifecycleId: "life-3", createdAt: 1796510000000 };
  write({ ...sampleState(), cards: [{ ...plan!, title: "Plan: revised", offerId: "offer-1b" }, note, arrived] });
  changed();
  await until(() => count() === "2/3");
  assert.equal(shown(), "card-2-note");
  assert.equal($("#axr-pager .dot")!.hidden, false);
  assert.equal($("#axr-pager .dot")!.parentElement!.dataset.page, "1");

  $("#axr-list-switch")!.click();
  assert.deepEqual(rows(), ["card-1-route", "card-2-note", "card-3-new"]);
  assert.equal($("#axr-list .row.unread")!.dataset.row, "card-3-new");
});

test("Got it on the last open card leaves Home empty and says what was pressed", async () => {
  const { $, until, write, shown, window, changed } = await openPage();
  // Only the note is open; its one button is Got it.
  write({ ...sampleState(), cards: [sampleState().cards[1]] });
  changed();
  await until(() => shown() === "card-2-note");
  $("[data-axr-done]")!.click();
  await until(() => shown() === undefined);
  assert.equal($("#axr-status")!.textContent, "Pressed: Got it");
  assert.equal($("#axr-empty")!.hidden, false);
  window.close();
});

// User request: “Expansion of the firstmate log is unnecessary, I can just click on the log item and get the proper log”.
test("the compact progress log has nothing to expand, follows live updates and opens the conversation when tapped", async (t) => {
  const { window, $, until, write, talkChanged } = await openPage();
  t.after(() => window.close());
  const preview = $("#axr-talk-preview")!;
  const dialog = $("#axr-sheet") as HTMLDialogElement;
  await until(() => !$("#axr-talk")!.hidden);
  assert.deepEqual([...$("#axr-talk")!.querySelectorAll("button")].map((button) => button.id), ["axr-talk-open"]);
  assert.equal(preview.textContent, "Working…");

  write({ ...sampleState(), busy: false });
  talkChanged();
  await until(() => preview.textContent === "Give the page a calmer look");
  assert.equal(dialog.open, false);

  // JSDOM lacks the native dialog operation; the history itself still comes from the page's request.
  dialog.showModal = () => { dialog.open = true; };
  $("#axr-talk-open")!.click();
  await until(() => dialog.querySelector(".sheet-body")!.textContent!.includes("Newest cards now come first."));
  assert.equal(dialog.open, true);
});

test("with Infinitary closed, one line says so and every change is off", async () => {
  const { window, $, until, file } = await openPage();
  const send = $("#axr-message .send") as HTMLButtonElement;
  assert.equal(send.disabled, false);
  writeFileSync(`${file}.closed`, "");
  $('[data-tab="activity"]')!.click();
  await until(() => send.disabled);
  assert.match($("#axr-reach")!.textContent!, /^Infinitary is closed on the Mac · since /);
  assert.equal($("#axr-off")!.textContent, "Changes are off until this Mac is back.");
  for (const control of window.document.querySelectorAll<HTMLButtonElement>(".choice:not([data-close]), .capsule textarea"))
    assert.equal(control.disabled, true, control.outerHTML);
  window.close();
});

// User request: “a list view for all the cards in the webpage client like the main client and the arrows and number should be in the top bar, when I click on aside the should show all as list”.
test("the count in the top bar switches to a list of every card, and a row opens its card with Back to list", async (t) => {
  const { window, $, until, shown } = await openPage();
  t.after(() => window.close());
  const rows = () => [...window.document.querySelectorAll<HTMLElement>("#axr-list .row")];
  assert.equal($("#axr-bar #axr-pager") !== null, true);
  assert.equal($("#axr-list-switch")!.textContent, "1/2");
  assert.equal($("#axr-list")!.hidden, true);

  $("#axr-list-switch")!.click();
  assert.equal($("#axr-list")!.hidden, false);
  assert.equal($("#axr-stage")!.hidden, true);
  assert.equal($("#axr-list-switch")!.textContent, "2 cards");
  assert.equal(window.localStorage.getItem("axr-list-view"), "list");
  assert.deepEqual(rows().map((row) => row.querySelector(".key")!.textContent), ["DEMO-10", "DEMO-11"]);
  assert.deepEqual(rows().map((row) => row.querySelector(".chip")!.textContent), ["Decision", "Note"]);
  assert.equal(rows()[0]!.querySelector(".title")!.textContent, "Plan: a phone-sized web app for your cards");
  // Phones have no hover: the minus is on every row and the check on the note.
  assert.equal(rows()[0]!.querySelector(".minus") !== null && rows()[0]!.querySelector(".rowdone") === null, true);
  assert.equal(rows()[1]!.querySelector(".rowdone") !== null, true);

  (rows()[1]!.querySelector(".open") as HTMLElement).click();
  await until(() => shown() === "card-2-note");
  assert.equal($("#axr-list")!.hidden, true);
  assert.equal($("#axr-list-switch")!.getAttribute("aria-label"), "Back to list");
  // Opening a row does not change the device's choice.
  assert.equal(window.localStorage.getItem("axr-list-view"), "list");
  $("#axr-list-switch")!.click();
  assert.equal($("#axr-list")!.hidden, false);
  assert.equal($("#axr-list-switch")!.textContent, "2 cards");
});

test("Aside opens the whole list with the put-aside cards unfolded, and a row there brings its card back", async (t) => {
  const { window, $, until, shown } = await openPage();
  t.after(() => window.close());
  const aside = $("#axr-bar .aside")!;
  assert.equal(aside.hidden, true);
  $("#axr-list-switch")!.click();
  ($("#axr-list [data-row-aside]") as HTMLElement).click();
  await until(() => !aside.hidden && shown() === "card-2-note");
  assert.equal(aside.textContent, "1 aside");
  assert.equal($("#axr-list-switch")!.textContent, "1 card");
  assert.equal(($("#axr-list .fold") as HTMLDetailsElement).open, false);

  aside.click();
  const fold = $("#axr-list .fold") as HTMLDetailsElement;
  assert.equal(fold.open, true);
  assert.equal(fold.querySelector("summary")!.textContent, "1 put aside");
  assert.equal(window.document.querySelectorAll("#axr-list > .row").length, 1);
  assert.equal(fold.querySelectorAll(".row.away").length, 1);

  (fold.querySelector(".open") as HTMLElement).click();
  await until(() => shown() === "card-1-route");
  assert.equal($("#axr-list")!.hidden, true);
  assert.equal($("#axr-bar .aside")!.hidden, true);
});

test("the check on a note's row presses Got it, and with one card left the list gives way to that card", async (t) => {
  const { window, $, until, changed, changes, shown } = await openPage();
  t.after(() => window.close());
  $("#axr-list-switch")!.click();
  const before = changes().length;
  ($("#axr-list [data-row-done]") as HTMLElement).click();
  await until(() => changes().length > before);
  changed();
  await until(() => $("#axr-pager")!.hidden === true);
  assert.equal($("#axr-status")!.textContent, "Pressed: Got it");
  assert.equal($("#axr-stage")!.hidden, false);
  assert.equal($("#axr-list")!.hidden, true);
  assert.equal(shown(), "card-1-route");
});

test("the list returns, lit on the row the Mac would bring up, when the card opened from it is answered elsewhere", async (t) => {
  const { window, $, until, arrive, shown, write, changed } = await openPage();
  t.after(() => window.close());
  arrive();
  await until(() => !$("#axr-pager .dot")!.hidden);
  $("#axr-list-switch")!.click();
  ($('#axr-list [data-row-open="card-1-route"]') as HTMLElement).click();
  await until(() => shown() === "card-1-route" && $("#axr-list")!.hidden === true);
  const [, note] = sampleState().cards;
  write({ ...sampleState(), cards: [note, { ...note!, id: "card-3-new", title: "Pick a release date", offerId: "offer-3", lifecycleId: "life-3", createdAt: 1796510000000 }] });
  changed();
  await until(() => $("#axr-list")!.hidden === false);
  // The first unread card, as on the Mac; the note next to it was already read.
  assert.equal($("#axr-list .row.lit")!.dataset.row, "card-3-new");
  assert.equal($("#axr-list-switch")!.textContent, "2 cards");
});

// Opening or switching to the conversation's Cards tab scrolls to the newest card at the bottom, like Everything.
test("opening or switching to the Cards tab scrolls to the newest card at the bottom, even while another fetch is in flight", async (t) => {
  const world = setUp();
  const base = sampleState();
  const now = 1796509900000;
  // Fourteen waiting cards and four answered cards so Cards is taller than Everything's four rounds.
  world.write({
    ...base,
    cards: Array.from({ length: 14 }, (_, index) => ({
      ...base.cards[0]!,
      id: `wait-${index + 1}`,
      title: `Waiting card ${index + 1} of 14`,
      createdAt: now - (14 - index) * 3_600_000,
    })),
    rounds: Array.from({ length: 4 }, (_, index) => {
      const n = 4 - index;
      return {
        kind: "choice",
        id: `round-card-${n}`,
        at: now - index * 3_600_000,
        card: { id: `answered-${n}`, title: `Answered card ${n} of 4`, presentation: "decision", taskKey: "DEMO-11" },
        label: "Approve",
      };
    }),
  });
  const html = await (await world.app.request("/", { headers: { accept: "text/html" } })).text();
  const htmxScript = await (await world.app.request("/htmx.js")).text();
  const dom = new JSDOM(html, { url: "https://mac:8443/", runScripts: "outside-only" });
  const { window } = dom;
  t.after(() => window.close());

  const pending = new Map<string, () => void>();
  const hold = (match: string) => new Promise<void>((resolve) => pending.set(match, resolve));
  const release = (match: string) => {
    const go = pending.get(match);
    pending.delete(match);
    go?.();
  };
  let holdNext = "";
  const heard = new Map<string, () => void>();
  Object.assign(window, {
    fetch: async (path: string, init?: RequestInit) => {
      const target = String(path);
      if (holdNext && target.includes(holdNext)) {
        const key = holdNext;
        holdNext = "";
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
          if (init?.signal?.aborted) return onAbort();
          init?.signal?.addEventListener("abort", onAbort, { once: true });
          hold(key).then(() => {
            init?.signal?.removeEventListener("abort", onAbort);
            resolve();
          });
        });
      }
      return world.app.request(target, {
        method: init?.method ?? "GET",
        headers: { host: "mac:8443", origin: "https://mac:8443", ...(init?.headers as Record<string, string>) },
      });
    },
    EventSource: class {
      addEventListener(name: string, listener: () => void) {
        heard.set(name, listener);
      }
    },
  });
  // JSDOM requires the XPath result type argument that browsers default to ANY_TYPE (0), which htmx 4 omits.
  const evaluate = window.XPathExpression.prototype.evaluate;
  window.XPathExpression.prototype.evaluate = function (contextNode, type = 0, result = null) {
    return evaluate.call(this, contextNode, type, result);
  };
  window.eval(htmxScript);
  window.eval(script);

  const $ = (selector: string) => window.document.querySelector<HTMLElement>(selector)!;
  const dialog = $("#axr-sheet") as HTMLDialogElement;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  const box = dialog.querySelector<HTMLElement>(".sheet-body")!;
  // JSDOM has no layout engine; derive box geometry from rendered rows with browser-style scrollTop clamping.
  const VIEWPORT = 400;
  const ROW = 80;
  let top = 0;
  const scrollHeightOf = () => box.querySelectorAll(".tile, .round-block").length * ROW;
  const maxScrollOf = () => Math.max(0, scrollHeightOf() - VIEWPORT);
  Object.defineProperties(box, {
    clientHeight: { get: () => VIEWPORT },
    scrollHeight: { get: scrollHeightOf },
    scrollTop: {
      get: () => Math.min(top, maxScrollOf()),
      set: (value: number) => { top = Math.max(0, Math.min(Number(value), maxScrollOf())); },
    },
  });
  const until = async (done: () => boolean) => {
    const from = Date.now();
    while (!done()) {
      assert.ok(Date.now() - from < 5000, "the conversation sheet did not finish updating");
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  await until(() => !$("#axr-talk").hidden);

  holdNext = "segment=all";
  $("#axr-talk-open").click();
  await until(() => pending.has("segment=all"));
  $('#axr-sheet [data-cv="cards"]').click();
  release("segment=all");
  await until(() => box.querySelectorAll(".tile").length === 18);
  assert.equal(box.querySelectorAll(".tile .title")[17]!.textContent, "Answered card 4 of 4");
  assert.equal(box.scrollTop, 18 * ROW - VIEWPORT);

  box.scrollTop = 0;
  dialog.close();
  box.replaceChildren();
  holdNext = "/fragments/tasks";
  $('[data-tab="tasks"]').click();
  await until(() => pending.has("/fragments/tasks"));
  $("#axr-talk-open").click();
  await until(() => box.querySelectorAll(".tile").length === 18);
  assert.equal(box.scrollTop, 18 * ROW - VIEWPORT);
  release("/fragments/tasks");

  box.scrollTop = 100;
  const current = JSON.parse(readFileSync(world.file, "utf8"));
  world.write({
    ...current,
    cards: [...current.cards, { ...base.cards[0]!, id: "wait-15", title: "Waiting card 15 of 15", createdAt: now + 60_000 }],
  });
  heard.get("cards")!();
  await until(() => box.querySelectorAll(".tile").length === 19);
  assert.equal(box.scrollTop, 100);
});
