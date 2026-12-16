import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { chromium, type Page } from "playwright";
import { sampleState } from "../sample.ts";
import { setUp } from "../support/app.ts";

// User request: "I dont want to reload the web app when a card changes and for all other things. Everything
// should be hot swapped". Each test is one of the approved plan's journeys, on a phone and on a desktop window.
const sizes = [
  { name: "phone", viewport: { width: 390, height: 844 }, mobile: true },
  { name: "desktop", viewport: { width: 1440, height: 900 }, mobile: false },
];

const filler = Array.from({ length: 24 }, (_, line) => `<p>Background line ${line + 1} for the route question below.</p>`).join("");
const body = (parts: { route?: string; extras?: boolean; pace?: boolean; text?: boolean; intro?: string }) => `${parts.intro ?? "<p>Choose how the page should be served.</p>"}${filler}
<fieldset><legend>Route</legend>${parts.route ?? `<label><input type="radio" name="route" value="tailnet"> Tailnet</label>
<label><input type="radio" name="route" value="lan"> Local network</label>
<label><input type="radio" name="route" value="else" data-inf-write-in> Something else</label>`}</fieldset>
${parts.extras === false ? "" : `<fieldset><legend>Extras</legend><label><input type="checkbox" name="extras" value="dark"> Dark</label><label><input type="checkbox" name="extras" value="wide"> Wide</label></fieldset>`}
${parts.pace ? `<fieldset><legend>Pace</legend><label><input type="radio" name="pace" value="slow" checked> Slow</label><label><input type="radio" name="pace" value="fast"> Fast</label></fieldset>` : ""}
${parts.text ? `<label>Name <input type="text" name="label"></label>` : ""}`;

const actions = [{ id: "approve", label: "Approve", default: true }];
const card = (extra: object = {}) => ({
  id: "card-a",
  title: "Choose a route",
  meta: "Plan the web app",
  taskId: "task-10",
  author: "crewmate",
  body: body({ text: true }),
  actions,
  offerId: "offer-1",
  lifecycleId: "life-1",
  createdAt: 1796509000000,
  priority: 0,
  ...extra,
});
const second = (extra: object = {}) =>
  card({ id: "card-b", title: "Pick a pace", taskId: "task-11", body: body({ intro: "<p>Second card.</p>", extras: false, pace: true }), offerId: "offer-2", lifecycleId: "life-2", createdAt: 1796509100000, ...extra });

/** The page under test, served from a handler the test can swap, as a restart does. */
async function open(size: (typeof sizes)[number], t: { after: (done: () => unknown) => void }, cards = [card()], code = "code-one") {
  const folder = mkdtempDisposableSync(join(tmpdir(), "web-live-"));
  t.after(() => folder[Symbol.dispose]());
  let world = setUp(undefined, folder.path, code);
  world.write({ ...sampleState(), cards });
  let handler = world.app.fetch;
  // The page is served over http here, so a press carries the origin the app expects from its own https address.
  const server = createServer(
    getRequestListener((request, env) => {
      const headers = new Headers(request.headers);
      if (request.method !== "GET") headers.set("origin", `https://${headers.get("host")}`);
      return handler(new Request(request, { headers }), env);
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    server.closeAllConnections();
    server.close();
  });
  const page = await browser.newPage({ viewport: size.viewport, isMobile: size.mobile, hasTouch: size.mobile, colorScheme: "dark" });
  const navigations: string[] = [];
  page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) navigations.push(frame.url()); });
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  await page.locator("#axr-stage .card").waitFor();
  // A reload or a navigation loses this; a redraw in place does not.
  await page.evaluate(() => { (globalThis as { stayed?: boolean }).stayed = true; });
  const stayed = () => page.evaluate(() => (globalThis as { stayed?: boolean }).stayed === true);
  /** What the stand-in holds, changed the way the Mac changes a card: its revision moves, and the watch says so. */
  const bump = (change: (state: any) => void, quiet = false) => {
    const state = JSON.parse(readFileSync(world.file, "utf8"));
    change(state);
    if (!quiet) state.revision = (state.revision ?? 0) + 1;
    writeFileSync(world.file, JSON.stringify(state));
  };
  /** A new server process: another key. Its connections drop, unless the old stream is kept up. */
  const restart = (next: string, dropStreams = true) => {
    world = setUp(undefined, folder.path, next);
    handler = world.app.fetch;
    if (dropStreams) server.closeAllConnections();
  };
  return { page, bump, restart, stayed, navigations, world: () => world };
}

/** Where the card is scrolled: the page on a phone, the card's body in the desktop frame. */
const scrolled = (page: Page) =>
  page.evaluate(() => Math.max(scrollY, document.querySelector("#axr-stage .body")?.scrollTop ?? 0));
const scrollCardTo = (page: Page, top: number) =>
  page.evaluate((to) => {
    const inner = document.querySelector("#axr-stage .body") as HTMLElement;
    if (getComputedStyle(inner).overflowY === "auto" && inner.scrollHeight > inner.clientHeight) inner.scrollTop = to;
    else scrollTo(0, to);
  }, top);
const title = (page: Page) => page.locator("#axr-stage h1").innerText();
const titleBecomes = (page: Page, words: string) => page.waitForFunction((want) => document.querySelector("#axr-stage h1")?.textContent === want, words, { timeout: 8000 });
const pick = (page: Page, name: string, value: string) => page.locator(`#axr-stage .body input[name="${name}"][value="${value}"]`);

// Phone mis-tap report: a reply, opening the thread or a revision could put a different choice under a finger.
for (const width of [360, 384, 412]) {
  const phone = { name: "phone", viewport: { width, height: 832 }, mobile: true };
  const plan = sampleState().cards[0];

  test(`at ${width}px Abandon needs confirmation on the card and in the sheet`, async (t) => {
    const { page, world } = await open(phone, t, [card(plan)]);
    const prompts: string[] = [];
    page.on("dialog", (dialog) => {
      prompts.push(dialog.message());
      return prompts.length === 1 ? dialog.dismiss() : dialog.accept();
    });
    const abandon = page.getByRole("button", { name: "Abandon" });
    await scrollCardTo(page, Number.MAX_SAFE_INTEGER);
    await abandon.tap();
    assert.deepEqual(prompts, ["Abandon?"]);
    assert.deepEqual(world().changes(), [], "cancel sends nothing");
    await page.locator(".thread-open").tap();
    await abandon.tap();
    await page.locator("#axr-empty").waitFor();
    assert.deepEqual(prompts, ["Abandon?", "Abandon?"]);
    assert.deepEqual(world().changes().map((args) => args.at(-1)), ["abandon"]);
  });

  test(`at ${width}px my first reply leaves the card visible and its sheet keeps the footer rows`, async (t) => {
    const { page } = await open(phone, t, [card({ ...plan, id: "card-a" })]);
    await page.locator("[data-axr-reply] textarea").fill("Please keep the full card.");
    await scrollCardTo(page, Number.MAX_SAFE_INTEGER);
    await page.locator("[data-axr-reply] .send").tap();
    await page.locator('.thread-list [data-who="captain"]').first().waitFor({ state: "attached" });
    assert.ok(await page.locator(".thread-cue").isVisible(), "the reply appears on the card, not in a sheet");
    assert.ok(await page.locator(".thread-open").isVisible());
    const rows = () => page.locator(".card .actions").evaluate((footer) => [...footer.querySelectorAll("[data-axr-act]")].map((button) => {
      const { left, top } = button.getBoundingClientRect();
      return [left, top - footer.getBoundingClientRect().top];
    }));
    const face = await rows();
    await page.locator(".thread-open").tap();
    assert.ok(await page.locator(".thread").isVisible());
    assert.deepEqual(await rows(), face);
  });

  test(`at ${width}px a revision keeps the footer in place and the old choices out of reach`, { timeout: 30000 }, async (t) => {
    const { page, bump, world } = await open(phone, t, [card(plan)]);
    await pick(page, "route", "tailscale").tap();
    await pick(page, "body", "full").tap();
    await page.evaluate(() => document.fonts.ready);
    await scrollCardTo(page, Number.MAX_SAFE_INTEGER);
    const approve = page.locator("[data-axr-default]");
    const before = (await approve.boundingBox())!;
    const footer = page.locator(".card .actions");
    const bounds = await footer.boundingBox();
    const hold = Promise.withResolvers<void>();
    await page.route("**/cards/*/fragment", async (route) => { await hold.promise; await route.continue(); }, { times: 1 });
    bump((state) => Object.assign(state.cards[0], { offerId: "offer-2", title: "Revised routes" }));
    await page.locator("[data-axr-revising]").waitFor();
    assert.equal(await approve.isVisible(), false);
    assert.deepEqual(await footer.boundingBox(), bounds);
    hold.resolve();
    await titleBecomes(page, "Revised routes");
    assert.deepEqual(await approve.boundingBox(), before);
    await page.touchscreen.tap(before.x + before.width / 2, before.y + before.height / 2);
    await page.locator("#axr-empty").waitFor();
    assert.deepEqual(world().changes().map((args) => args.at(-1)), ["approve"]);
  });
}

for (const size of sizes) {
  // Plan live-in-place (1), (3), (4): a revision, a new opening, and a press refused because the card changed.
  test(`on a ${size.name} a revised card redraws in place with picks kept, a new opening starts clean, and a refused press redraws`, { timeout: 90000 }, async (t) => {
    const { page, bump, stayed, navigations, world } = await open(size, t);
    await pick(page, "route", "lan").check();
    await pick(page, "extras", "wide").check();
    await pick(page, "route", "else").check();
    await page.locator("#axr-stage .body input.written").fill("Carrier pigeon");
    await page.locator('#axr-stage .body input[name="label"]').fill("Ada");
    await page.locator('#axr-stage .body input[name="label"]').blur();
    await scrollCardTo(page, 260);
    const before = await scrolled(page);
    assert.ok(before > 100, `the card scrolled, ${before}px`);

    // (1) One revision: a new title and body, one question gone, one new, one kept.
    bump((state) => {
      Object.assign(state.cards[0], { title: "Choose a route, revised", offerId: "offer-1b", body: body({ extras: false, pace: true, text: true, intro: "<p>Revised: the tailnet needs a login.</p>" }) });
    });
    await titleBecomes(page, "Choose a route, revised");
    assert.match(await page.locator("#axr-stage .body").innerText(), /Revised: the tailnet needs a login\./);
    assert.equal(await pick(page, "route", "else").isChecked(), true, "the pick stays by question name");
    assert.equal(await page.locator("#axr-stage .body input.written").inputValue(), "Carrier pigeon", "Something else keeps its words");
    assert.equal(await page.locator('#axr-stage .body input[name="label"]').inputValue(), "Ada");
    assert.equal(await page.locator('#axr-stage .body input[name="extras"]').count(), 0, "a question that is gone is gone");
    assert.equal(await pick(page, "pace", "slow").isChecked(), true, "a new question starts at the new proposal");
    assert.ok(Math.abs((await scrolled(page)) - before) <= 2, `the scroll stays, ${before} then ${await scrolled(page)}`);
    assert.equal(await page.locator("#axr-status").isVisible(), false, "nothing is said: no reload is asked for");

    // A choice that no longer exists starts at the new proposal; one that remains keeps its pick.
    bump((state) => {
      Object.assign(state.cards[0], {
        title: "Choose a route, again",
        offerId: "offer-1c",
        body: body({ route: `<label><input type="radio" name="route" value="cloud" checked> Cloud</label><label><input type="radio" name="route" value="lan"> Local network</label>`, extras: false, pace: true, text: true }),
      });
    });
    await titleBecomes(page, "Choose a route, again");
    assert.equal(await pick(page, "route", "cloud").isChecked(), true, "the pick of a vanished choice gives way to the new proposal");
    assert.equal(await page.locator('#axr-stage .body input[name="label"]').inputValue(), "Ada");

    // (3) A new opening of the card starts with no picks.
    await pick(page, "route", "lan").check();
    bump((state) => Object.assign(state.cards[0], { title: "Choose a route, reopened", offerId: "offer-9", lifecycleId: "life-9" }));
    await titleBecomes(page, "Choose a route, reopened");
    assert.equal(await pick(page, "route", "lan").isChecked(), false, "a new opening has no picks");
    assert.equal(await page.locator('#axr-stage .body input[name="label"]').inputValue(), "");

    // (4) The card changes with no word reaching the page; the press is refused, and the card redraws, picks kept.
    await pick(page, "route", "lan").check();
    bump((state) => Object.assign(state.cards[0], { title: "Choose a route, quietly changed", offerId: "offer-10" }), true);
    await page.locator("#axr-stage [data-axr-default]").click();
    await titleBecomes(page, "Choose a route, quietly changed");
    assert.equal(await page.locator("#axr-status").innerText(), "This card changed. Check it and press again.");
    assert.equal(await pick(page, "route", "lan").isChecked(), true, "the pick survives the refusal");
    assert.equal(await stayed(), true, "no navigation");
    assert.equal(navigations.length, 1, `the page was loaded once, not ${navigations.join(", ")}`);
    assert.equal(world().sent().filter((argv) => argv[1] === "act").length, 1, "the refused press reached the stand-in once, and was refused");
    assert.equal(JSON.parse(readFileSync(world().file, "utf8")).cards.length, 1, "the card is still open");
    await page.locator("#axr-stage [data-axr-default]").click();
    await page.locator("#axr-empty").waitFor({ state: "visible" });
    assert.equal(world().sent().filter((argv) => argv[1] === "act").length, 2, "pressing again goes through once more");
    assert.equal(JSON.parse(readFileSync(world().file, "utf8")).cards.length, 0, "and closes the card");
  });

  // Plan live-in-place (2): the reply box keeps focus, words, attachments and caret; a body field redraws on blur.
  test(`on a ${size.name} a revision keeps the reply box's words, attachment and caret, and waits for a body field's focus to leave`, { timeout: 90000 }, async (t) => {
    const { page, bump, stayed } = await open(size, t);
    const reply = page.locator("#axr-stage [data-axr-reply] textarea");
    await reply.fill("Please keep the tailnet");
    await page.locator('#axr-stage [data-axr-reply] input[type="file"]').setInputFiles({ name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("notes") });
    await page.locator("#axr-stage [data-axr-reply] .chips button").waitFor();
    await reply.focus();
    await reply.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(7, 12));
    bump((state) => Object.assign(state.cards[0], { title: "Choose a route, with a reply open", offerId: "offer-2" }));
    await titleBecomes(page, "Choose a route, with a reply open");
    assert.equal(await reply.inputValue(), "Please keep the tailnet");
    assert.deepEqual(await reply.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd, document.activeElement === node]), [7, 12, true], "the caret and focus stay");
    assert.equal(await page.locator("#axr-stage [data-axr-reply] .chips button").count(), 1, "the attachment stays");

    const field = page.locator('#axr-stage .body input[name="label"]');
    await field.focus();
    await field.pressSequentially("Grace");
    bump((state) => Object.assign(state.cards[0], { title: "Choose a route, field held", offerId: "offer-3" }));
    await page.waitForTimeout(3200);
    assert.equal(await title(page), "Choose a route, with a reply open", "the body field being typed in is not redrawn under the cursor");
    assert.equal(await field.inputValue(), "Grace");
    await field.evaluate((node: HTMLInputElement) => node.blur());
    await titleBecomes(page, "Choose a route, field held");
    assert.equal(await page.locator('#axr-stage .body input[name="label"]').inputValue(), "Grace", "the words typed there stay");
    assert.equal(await stayed(), true);
  });

  // Plan live-in-place (5): a thread line on a card kept in memory shows when the card is shown.
  test(`on a ${size.name} a thread line on a card read ahead shows when that card is shown`, { timeout: 60000 }, async (t) => {
    const { page, bump } = await open(size, t, [card(), second()]);
    await page.waitForResponse((response) => response.url().endsWith("/cards/card-b/fragment"));
    bump((state) => { state.threads = { "card-b": [{ who: "crewmate", at: "2026-12-05T22:00:00.000Z", text: "A line that arrived while you read the first card." }] }; }, true);
    await page.getByRole("button", { name: "Next card" }).click();
    await page.waitForFunction(() => document.querySelector("#axr-stage .card")?.getAttribute("data-axr-id") === "card-b");
    await page.locator("#axr-stage .thread-list .msg").waitFor({ state: "attached", timeout: 8000 });
    assert.match(await page.locator("#axr-stage .thread-list .msg").first().innerText(), /A line that arrived while you read the first card\./);
    assert.equal(await page.locator("#axr-stage .thread-open .n").innerText(), "1", "the head's count follows");
  });

  // Plan live-in-place (6): a board push alone redraws Tasks, an open record and a card head's task key.
  test(`on a ${size.name} a push of the board alone redraws the card head's task key, Tasks and an open record`, { timeout: 90000 }, async (t) => {
    const { page, bump, stayed } = await open(size, t);
    assert.equal(await page.locator("#axr-stage .head .key").innerText(), "DEMO-10");
    bump((state) => { state.board.tasks[0].key = "DEMO-99"; state.channels = ["inf:tasks"]; });
    await page.waitForFunction(() => document.querySelector("#axr-stage .head .key")?.textContent === "DEMO-99", undefined, { timeout: 8000 });

    await page.locator('[data-tab="tasks"]').click();
    await page.locator('[data-view="tasks"] [data-task]').first().waitFor();
    const rows = () => page.locator('[data-view="tasks"] [data-task]').count();
    const had = await rows();
    bump((state) => {
      state.tasks.push({ key: "DEMO-77", title: "A task that only the board knew", status: "open", lane: "working", activity: "Working", goal: "Show up without a reload.", blocked_by: [] });
      state.channels = ["inf:tasks:delta"];
    });
    await page.waitForFunction((count) => document.querySelectorAll('[data-view="tasks"] [data-task]').length === count + 1, had, { timeout: 8000 });

    await page.locator('[data-task="DEMO-77"]').click();
    await page.locator("#axr-record .record").waitFor();
    assert.match(await page.locator("#axr-record").innerText(), /Show up without a reload\./);
    bump((state) => {
      state.tasks.find((task: { key: string }) => task.key === "DEMO-77").goal = "Say the new goal in place.";
      state.channels = ["inf:tasks"];
    });
    await page.waitForFunction(() => document.querySelector("#axr-record")?.textContent?.includes("Say the new goal in place."), undefined, { timeout: 8000 });
    assert.equal(await stayed(), true);
  });

  // Plan live-in-place (7): after a restart, a reply and a press each go through once with no navigation.
  test(`on a ${size.name} a reply and a press after a server restart each go through once, with no navigation`, { timeout: 90000 }, async (t) => {
    const { page, restart, stayed, navigations, world } = await open(size, t, [card({ body: "<p>Plain card.</p>" }), second({ body: "<p>Another card.</p>" })]);
    const keyReads: string[] = [];
    page.on("request", (request) => { if (new URL(request.url()).pathname === "/page") keyReads.push(request.url()); });
    // The old stream stays up, so the first thing the page learns is the refusal of its old key.
    restart("code-one", false);
    await page.locator("#axr-stage [data-axr-reply] textarea").fill("Is the new server there?");
    await page.locator("#axr-stage [data-axr-reply] .send").click();
    await page.waitForFunction(() => document.querySelector("#axr-status")?.textContent === "Reply sent.");
    assert.equal(world().sent().filter((argv) => argv[0] === "card" && argv[1] === "reply").length, 1, "the reply reached Infinitary once");
    assert.equal(keyReads.length, 1, "the page asked for the new key once");

    // A second restart that drops the stream: the reconnect's first message carries the key, so no refusal comes at all.
    // The stream's first message comes before the reads it triggers, so a /home after the new /events follows it.
    const seen: string[] = [];
    page.on("request", (request) => seen.push(new URL(request.url()).pathname));
    restart("code-one");
    for (let tries = 0; !(seen.includes("/events") && seen.slice(seen.indexOf("/events")).includes("/home")); tries++) {
      assert.ok(tries < 300, `the page did not reconnect: ${seen.join(" ")}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    keyReads.length = 0;
    await page.locator("#axr-stage [data-axr-default]").click();
    await page.waitForFunction(() => document.querySelector("#axr-stage .card")?.getAttribute("data-axr-id") === "card-b");
    assert.equal(world().sent().filter((argv) => argv[0] === "card" && argv[1] === "act").length, 1, "the press reached Infinitary once");
    assert.equal(keyReads.length, 0, "the stream had already brought the key");
    assert.equal(await stayed(), true);
    assert.equal(navigations.length, 1);
  });

  // Plan live-in-place (8): new page code swaps an idle page, back where it was, and waits while words or a sheet are open.
  test(`on a ${size.name} new page code reloads an idle page back where it was and waits for words, picks and sheets`, { timeout: 120000 }, async (t) => {
    const { page, restart, stayed } = await open(size, t, [card({ body: body({}) }), second()]);
    await page.getByRole("button", { name: "Next card" }).click();
    await page.waitForFunction(() => document.querySelector("#axr-stage .card")?.getAttribute("data-axr-id") === "card-b");
    await scrollCardTo(page, 200);
    const place = async (code: string, tab = "/") => {
      await page.waitForFunction(() => (globalThis as { stayed?: boolean }).stayed !== true, undefined, { timeout: 15000 });
      await page.locator("#axr-stage .card, #axr-empty:not([hidden])").first().waitFor({ state: "attached" });
      assert.equal(new URL(page.url()).pathname, tab, `${code}: the same tab`);
      await page.evaluate(() => { (globalThis as { stayed?: boolean }).stayed = true; });
    };
    const held = async (what: string) => {
      await page.waitForTimeout(3000);
      assert.equal(await stayed(), true, `${what} waits`);
    };

    // Unsent words hold the swap; once they are gone the page swaps, on the same card and scroll.
    const words = page.locator("#axr-stage [data-axr-reply] textarea");
    await words.fill("half a thought");
    restart("code-two");
    await held("unsent words");
    // The notice that the Mac was out of reach, shown while the stream reconnected, moves the card when it goes.
    await page.waitForFunction(() => (document.querySelector("#axr-reach") as HTMLElement).hidden);
    // The scroll is set while the words still hold the swap; `fill` would move it, so the words go by event.
    await scrollCardTo(page, 200);
    const at = await scrolled(page);
    await words.evaluate((node: HTMLTextAreaElement) => { node.value = ""; node.dispatchEvent(new Event("input", { bubbles: true })); });
    await place("code-two");
    await page.waitForFunction(() => document.querySelector("#axr-stage .card")?.getAttribute("data-axr-id") === "card-b");
    await page.waitForFunction((want) => Math.abs(Math.max(scrollY, document.querySelector("#axr-stage .body")?.scrollTop ?? 0) - want) <= 2, at, { timeout: 4000 })
      .catch(async () => assert.fail(`the same scroll, ${at} then ${await scrolled(page)}`));

    // A pick holds it until the card is pressed.
    await pick(page, "pace", "fast").check();
    restart("code-three");
    await held("a pick");
    await page.locator("#axr-stage [data-axr-default]").click();
    await place("code-three");

    // An open sheet holds it until Done.
    await page.locator("#axr-talk-open").click();
    restart("code-four");
    await held("an open sheet");
    await page.locator("#axr-sheet [data-close]").first().click();
    await place("code-four");

    // The tab is kept.
    await page.locator('[data-tab="tasks"]').click();
    restart("code-five");
    await place("code-five", "/tasks");
    assert.equal(await page.locator('[data-tab="tasks"]').getAttribute("aria-selected"), "true");
  });
}
