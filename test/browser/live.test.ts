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
import { secretCard } from "../support/secrets.ts";
import { more } from "../support/phone.ts";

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

/** The approved deck scrolls the card on a phone and just the body in the desktop frame. */
const scrolled = (page: Page) =>
  page.evaluate(() => Math.max(document.querySelector("#axr-stage .card")!.scrollTop, document.querySelector("#axr-stage .body")!.scrollTop));
const scrollCardTo = (page: Page, top: number) =>
  page.evaluate((to) => {
    const inner = document.querySelector("#axr-stage .body") as HTMLElement;
    if (getComputedStyle(inner).overflowY === "auto" && inner.scrollHeight > inner.clientHeight) inner.scrollTop = to;
    else document.querySelector("#axr-stage .card")!.scrollTop = to;
  }, top);
const title = (page: Page) => page.locator("#axr-stage h1").innerText();
const titleBecomes = (page: Page, words: string) => page.waitForFunction((want) => document.querySelector("#axr-stage h1")?.textContent === want, words, { timeout: 8000 });
const pick = (page: Page, name: string, value: string) => page.locator(`#axr-stage .body input[name="${name}"][value="${value}"]`);

// Phone mis-tap report: a reply, opening the thread or a revision could put a different choice under a finger.
for (const width of [360, 384, 412]) {
  const phone = { name: "phone", viewport: { width, height: 832 }, mobile: true };
  const plan = sampleState().cards[0];

  test(`at ${width}px Abandon needs confirmation on the front and back`, async (t) => {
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
    await page.locator("#axr-deck-thread").tap();
    await abandon.tap();
    await page.locator("#axr-empty").waitFor();
    assert.deepEqual(prompts, ["Abandon?", "Abandon?"]);
    assert.deepEqual(world().changes().map((args) => args.at(-1)), ["abandon"]);
  });

  test(`at ${width}px my first reply stays on the back and the front keeps the same footer rows`, async (t) => {
    const { page } = await open(phone, t, [card({ ...plan, id: "card-a" })]);
    await page.locator("#axr-deck-thread").tap();
    await page.locator("[data-axr-reply] textarea").fill("Please keep the full card.");
    await scrollCardTo(page, Number.MAX_SAFE_INTEGER);
    await page.locator("[data-axr-reply] .send").tap();
    await page.locator('.thread-list [data-who="captain"]').first().waitFor({ state: "attached" });
    assert.ok(await page.locator(".thread").isVisible());
    const waitForFlip = () => page.locator(".card").evaluate(async (card) => { for (const animation of card.getAnimations()) await animation.finished; });
    await page.locator(".thread-done").tap();
    await waitForFlip();
    assert.ok(await page.locator(".thread-cue").isVisible(), "the reply appears on the front");
    assert.ok(await page.locator("#axr-deck-thread").isVisible());
    const rows = () => page.locator(".card .actions").evaluate((footer) => [...footer.querySelectorAll("[data-axr-act]")].map((button) => {
      const { left, top } = button.getBoundingClientRect();
      return [left, top - footer.getBoundingClientRect().top];
    }));
    const face = await rows();
    await page.locator("#axr-deck-thread").tap();
    await waitForFlip();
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

  test(`on a ${size.name} ending a card keeps its question but clears the answer prompts`, async (t) => {
    const question = `<fieldset><legend>Which route?</legend>
      <label><input type="radio" name="route" value="lan" required> Local network</label>
      <label><input type="radio" name="route" value="tailnet"> Tailnet</label></fieldset>`;
    const { page, bump, world } = await open(size, t, [card({ body: question })]);
    const footer = page.locator("#axr-stage .actions");
    const status = page.locator("#axr-status");
    await footer.getByText("1 to answer").waitFor();
    await footer.getByRole("button", { name: "Approve" }).click();
    await status.getByText("Answer first: route").waitFor();
    assert.deepEqual(world().changes(), []);

    // Withdrawal can leave both the offer and the required fields unchanged.
    bump((state) => Object.assign(state.cards[0], { ended: { line: "The routes changed." }, actions: [], replies: false, noteDone: { label: "Close" } }));
    const checkEnded = async () => {
      await page.locator('.chip[data-kind="ended"]').waitFor({ state: "attached" });
      if (size.mobile) assert.equal(await page.locator("#axr-deck-title .deck-kind").textContent(), "Ended", "the phone's bar says it");
      assert.ok(await page.getByRole("group", { name: "Which route?" }).isVisible());
      assert.equal(await footer.innerText(), "Close");
      assert.deepEqual(await footer.getByRole("button").allTextContents(), ["Close"]);
      assert.equal(await status.isVisible(), false);
    };
    await checkEnded();
    await page.reload();
    await checkEnded();
    await footer.getByRole("button", { name: "Close" }).click();
    await page.locator("#axr-empty").waitFor();
    assert.deepEqual(world().changes().map((args) => args[1]), ["inf:cards:note-done"]);
  });

  // Plan live-in-place (2): the reply box keeps focus, words, attachments and caret; a body field redraws on blur.
  test(`on a ${size.name} a revision keeps the reply box's words, attachment and caret, and waits for a body field's focus to leave`, { timeout: 90000 }, async (t) => {
    const { page, bump, stayed } = await open(size, t);
    if (size.mobile) await page.locator("#axr-deck-thread").tap();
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

    if (size.mobile) await page.locator(".thread-done").tap();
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
    // A fast read-ahead may already have finished by the time the first card is visible.
    await page.waitForFunction(() => performance.getEntriesByType("resource").some((entry) => entry.name.endsWith("/cards/card-b/fragment")));
    bump((state) => { state.threads = { "card-b": [{ who: "crewmate", at: "2026-12-05T22:00:00.000Z", text: "A line that arrived while you read the first card." }] }; }, true);
    await page.getByRole("button", { name: "Next card" }).click();
    await page.waitForFunction(() => document.querySelector("#axr-stage .card")?.getAttribute("data-axr-id") === "card-b");
    if (size.mobile) await page.locator("#axr-deck-thread").tap();
    const message = page.locator("#axr-stage .thread-list .msg p");
    await message.waitFor({ timeout: 8000 });
    assert.match(await message.innerText(), /A line that arrived while you read the first card\./);
    assert.equal(await page.locator("#axr-stage .thread-open .n").textContent(), "1", "the head's count follows");
    if (size.mobile) assert.equal(await page.locator("#axr-deck-thread .n").textContent(), "1", "the phone bar's count follows");
  });

  // Plan live-in-place (6): a board push alone redraws Tasks, an open record and a card head's task key.
  test(`on a ${size.name} a push of the board alone redraws the card head's task key, Tasks and an open record`, { timeout: 90000 }, async (t) => {
    const { page, bump, stayed } = await open(size, t);
    assert.equal(await page.locator("#axr-stage .head .key").innerText(), "DEMO-10");
    bump((state) => { state.board.tasks[0].key = "DEMO-99"; state.channels = ["inf:tasks"]; });
    await page.waitForFunction(() => document.querySelector("#axr-stage .head .key")?.textContent === "DEMO-99", undefined, { timeout: 8000 });

    await more(page);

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
    if (size.mobile) await page.locator("#axr-deck-thread").tap();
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
    if (size.mobile) await page.locator("#axr-deck-thread").tap();
    await words.fill("half a thought");
    if (size.mobile) await page.locator(".thread-done").tap();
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
    await page.waitForFunction((want) => Math.abs(Math.max(document.querySelector("#axr-stage .card")!.scrollTop, document.querySelector("#axr-stage .body")!.scrollTop) - want) <= 2, at, { timeout: 4000 })
      .catch(async () => assert.fail(`the same scroll, ${at} then ${await scrolled(page)}`));

    // A pick holds it until the card is pressed.
    await pick(page, "pace", "fast").check();
    restart("code-three");
    await held("a pick");
    await page.locator("#axr-stage [data-axr-default]").click();
    await place("code-three");

    // An open sheet holds it until Done.
    await more(page);
    await page.locator("#axr-talk-open").click();
    restart("code-four");
    await held("an open sheet");
    await page.locator("#axr-sheet [data-close]").first().click();
    await place("code-four");

    // The tab is kept.
    await more(page);
    await page.locator('[data-tab="tasks"]').click();
    restart("code-five");
    await place("code-five", "/tasks");
    assert.equal(await page.locator('[data-tab="tasks"]').getAttribute("aria-selected"), "true");
  });
}

// Approved Browse gesture: a slow drag needs more than 110 px, a flick does not. No swipe decides.
test("phone deck distinguishes a short drag from a flick and never presses merge or decline", async (t) => {
  const { page, world } = await open(sizes[0]!, t, [card({ actions: [
    { id: "decline", label: "Decline", danger: true },
    { id: "merge", label: "Merge", default: true, effect: { kind: "merge" } },
  ] }), second()]);
  const session = await page.context().newCDPSession(page);
  const swipe = async (dx: number, duration: number) => {
    const title = (await page.locator(".face h1").boundingBox())!;
    const y = title.y + title.height / 2;
    const x = dx < 0 ? 300 : 80;
    const end = Date.now() / 1000;
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", fraction: number) => session.send("Input.dispatchTouchEvent", {
      type, timestamp: end - (1 - fraction) * duration / 1000,
      touchPoints: type === "touchEnd" ? [] : [{ x: x + dx * fraction, y }],
    });
    await touch("touchStart", 0);
    await touch("touchMove", .5);
    await touch("touchMove", 1);
    await touch("touchEnd", 1);
    await page.locator(".card").evaluate(async (node) => { for (const a of node.getAnimations()) await a.finished; });
  };
  assert.equal(await page.locator("#axr-bars i").count(), 2);
  await swipe(-110, 500);
  assert.equal(await title(page), "Choose a route");
  await swipe(-130, 500);
  await titleBecomes(page, "Pick a pace");
  await swipe(80, 90);
  await titleBecomes(page, "Choose a route");
  assert.deepEqual(world().changes(), []);
});

// Approved shared read marks: an answer on a different card calls attention without reading it.
test("phone list prioritizes working over unread and only opening the Reply notice reports its update", async (t) => {
  const { page, bump, world } = await open(sizes[0]!, t, [card(), second({
    body: "<p>Pick a pace for nightly checks.</p><style>p{margin:0}</style>", awaiting: "answer", sentBackAt: 1796509200000,
  })]);
  // The face cannot draw. Only the matching answer on the back can count as read.
  await page.route(/\/cards\/card-b\/frame\?/, (route) => route.abort());
  await page.locator("#axr-list-switch").tap();
  const row = page.locator('[data-row="card-b"]');
  await row.waitFor();
  bump((state) => {
    state.channels = ["inf:tasks", "inf:cards"];
    state.board.tasks[1].activity = "running";
    Object.assign(state.cards[1], { currentUpdateId: "pace-revision", currentUpdateSeen: false });
  });
  await row.locator('[aria-label="Crewmate working"]').waitFor();
  const dot = () => row.locator(".new").evaluate((node) => {
    const reference = document.createElement("span");
    reference.style.color = "var(--hot)";
    node.append(reference);
    const hot = getComputedStyle(reference).color;
    reference.remove();
    return getComputedStyle(node).backgroundColor === hot;
  });
  assert.equal(await dot(), true);
  bump((state) => {
    state.board.tasks[1].activity = null;
    delete state.cards[1].awaiting;
    state.cards[1].currentUpdateId = "pace-answer";
    state.threads["card-b"] = [{ who: "crewmate", at: "2026-12-05T22:00:00.000Z", text: "The slow pace fits the nightly build." }];
  });
  await row.locator('[aria-label="Unread"]').waitFor();
  assert.equal(await dot(), false);
  const seen = () => world().inputs().filter((call) => call.channel === "inf:cards:seen-update").map((call) => call.values);
  assert.deepEqual(seen(), []);
  const notice = page.locator("#axr-reply-pill");
  assert.match(await notice.innerText(), /Pick a pace/);
  const sighting = () => page.waitForResponse("**/cards/card-b/seen", { timeout: 8000 });
  const [reported] = await Promise.all([sighting(), notice.tap()]);
  assert.equal(reported.status(), 200);
  assert.equal(await page.locator(".body > iframe").count(), 1);
  await page.locator(".thread .msg p").waitFor();
  assert.match(await page.locator(".thread .msg p").innerText(), /slow pace/);
  const first = ["card-b", "life-2", "pace-answer"];
  assert.deepEqual(seen(), [first]);
  const followup = sighting();
  bump((state) => {
    Object.assign(state.cards[1], { currentUpdateId: "pace-confirmed", currentUpdateSeen: false });
    state.threads["card-b"].push({ who: "crewmate", at: "2026-12-05T22:01:00.000Z", text: "Nightly checks are scheduled." });
  });
  assert.equal((await followup).status(), 200);
  assert.ok(await page.locator(".thread .msg p").filter({ hasText: "Nightly checks are scheduled." }).isVisible());
  assert.deepEqual(seen(), [first, ["card-b", "life-2", "pace-confirmed"]]);
});

// Approved first mate: use the canvas's real paint timestamps, not the delay requested of the timer.
test("phone first mate caps working, idle and salute draws and holds a still frame for reduced motion", { timeout: 30000 }, async (t) => {
  const { page, bump } = await open(sizes[0]!, t);
  const mate = page.locator("#axr-talk .first-mate");
  const pose = (name: string) => page.locator(`#axr-talk canvas[aria-label="First mate: ${name}"]`).waitFor({ timeout: 8000 });
  const rate = async (limit: number) => {
    const readings = await mate.evaluate((canvas: HTMLCanvasElement) => new Promise<number[]>((resolve) => {
      const ctx = canvas.getContext("2d")!;
      const clear = ctx.clearRect;
      const stamps: number[] = [];
      ctx.clearRect = function (...args) {
        clear.apply(this, args);
        stamps.push(performance.now());
        if (stamps.length === 4) {
          ctx.clearRect = clear;
          resolve(stamps);
        }
      };
    }));
    const span = readings.at(-1)! - readings[0]!;
    assert.ok(span >= 3000 / limit - 1, `four paints at ${limit} fps took ${span} ms`);
  };
  await more(page);
  await pose("working");
  await rate(20);
  bump((state) => { state.busy = false; state.events = [{ type: "firstmate_state", busy: false }]; });
  await pose("idle");
  await rate(6);
  bump((state) => { state.events = [{ type: "firstmate_emote", emote: "salute", text: "On it" }]; });
  await pose("salute");
  await rate(30);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await pose("idle");
  const frame = () => mate.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  const still = await frame();
  bump((state) => { Object.assign(state.cards[0], { title: "Choose the home route", offerId: "offer-2" }); delete state.events; });
  await titleBecomes(page, "Choose the home route");
  assert.equal(await frame(), still);
});

// At the approved 2× cap, the empty deck needs 300×300 pixels. A new canvas starts at 300×150.
test("phone first mate fills the square on a high-density empty deck", async (t) => {
  const { page, bump } = await open(sizes[0]!, t);
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setDeviceMetricsOverride", { ...sizes[0]!.viewport, mobile: true, deviceScaleFactor: 3 });
  bump((state) => { state.cards = []; });
  const large = page.locator('#axr-empty canvas[aria-label^="First mate:"]');
  await large.waitFor();
  assert.deepEqual(await large.evaluate((c: HTMLCanvasElement) => [c.clientWidth, c.clientHeight, c.width, c.height]), [150, 150, 300, 300]);
});

// Approved live thread: activity comes from the board; only the visible task's own words reach the back.
test("phone thread follows a waiting reply through live words, a step, a whole answer and Close", { timeout: 45000 }, async (t) => {
  const { page, bump, world } = await open(sizes[0]!, t, [card({ awaiting: "answer", sentBackAt: 1796509200000 })]);
  await page.locator("#axr-deck-thread").tap();
  const status = page.locator(".thread .work-line");
  const live = page.locator(".thread .live-words");
  assert.match(await status.innerText(), /^Saved/);
  bump((state) => { state.channels = ["inf:tasks"]; state.board.tasks[0].activity = "starting"; });
  await status.filter({ hasText: "Waking up" }).waitFor();
  bump((state) => {
    state.board.tasks[0].activity = "running";
    state.details = { "task-10": { events: [{ kind: "progress", text: "Comparing routes", at: 1796509400000 }] } };
    state.live = { "task-10": { taskId: "task-10", text: "Checking the login flow.", since: 1796509300000 } };
  });
  await live.waitFor();
  assert.equal(await status.innerText(), "working · Comparing routes");
  assert.equal(await live.innerText(), "Checking the login flow.");
  bump((state) => {
    delete state.channels;
    state.events = [{ type: "tool_start", taskId: "task-10", callId: "compare", toolName: "bash" }];
    state.live["task-10"].text = "";
  });
  await live.waitFor({ state: "hidden" });
  bump((state) => {
    state.channels = ["inf:tasks", "inf:cards", "inf:cards:thread"];
    state.board.tasks[0].activity = null;
    delete state.cards[0].awaiting;
    state.threads["card-a"] = [{ who: "crewmate", at: "2026-12-05T22:00:00.000Z", text: "Both routes require a login." }];
  });
  await page.locator(".thread .msg p").waitFor();
  await status.waitFor({ state: "hidden" });
  assert.equal(await page.locator("#axr-reply-pill").count(), 0);
  assert.match(await page.locator(".thread .msg p").innerText(), /^Both routes require a login\./);
  // An author’s reason is plain text, on a live redraw and on the next visit.
  const line = "Its crewmate ended this card: the routes changed for <a> & <form> elements. Nothing on it waits on you.";
  bump((state) => Object.assign(state.cards[0], { ended: { line }, actions: [], replies: false, noteDone: { label: "Close" } }));
  await page.locator('.chip[data-kind="ended"]').waitFor({ state: "attached" });
  assert.equal(await page.locator(".note").innerText(), line);
  await page.reload();
  assert.equal(await page.locator(".note").innerText(), line);
  await page.getByRole("button", { name: "Close", exact: true }).tap();
  await page.locator("#axr-empty").waitFor();
  assert.deepEqual(world().changes().map((args) => args[1]), ["inf:cards:note-done"]);
});

// A shared sighting must wait for the current sealed document, not its surrounding card or an old frame.
test("deck waits for the framed update to draw on mount, return and revision", { timeout: 35000 }, async (t) => {
  const { page, bump, world } = await open(sizes[0]!, t, [card(), second({
    body: "<p>Choose the pace for nightly checks.</p><style>p{margin:0}</style>", currentUpdateId: "pace-first", currentUpdateSeen: false,
  })]);
  const reports: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/cards/card-b/seen")) reports.push(request.postDataJSON().updateId);
  });
  const seen = () => world().inputs().filter((call) => call.channel === "inf:cards:seen-update").map((call) => call.values[2]);
  const expected: string[] = [];
  for (const update of ["pace-first", "pace-answer", "pace-revision"]) {
    const hold = Promise.withResolvers<void>();
    const reached = page.waitForRequest(/\/cards\/card-b\/frame\?/, { timeout: 8000 });
    await page.route(/\/cards\/card-b\/frame\?/, async (route) => {
      await hold.promise;
      await route.continue();
    }, { times: 1 });
    if (update === "pace-answer") {
      await page.getByRole("button", { name: "Previous card" }).tap();
      await titleBecomes(page, "Choose a route");
      bump((state) => Object.assign(state.cards[1], { currentUpdateId: update, currentUpdateSeen: false }));
      await page.locator("#axr-bars .unread").waitFor();
    }
    if (update === "pace-revision") bump((state) => Object.assign(state.cards[1], { offerId: "offer-revised", currentUpdateId: update, currentUpdateSeen: false }));
    else await page.getByRole("button", { name: "Next card" }).tap();
    await reached;
    await page.locator(`.thread-list[data-update="${update}"]`).waitFor({ state: "attached" });
    // Give the outer card its two paints while the actual document is still blocked.
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))));
    const before = reports.slice();
    const height = await page.locator(".body > iframe").evaluate((frame) => frame.getBoundingClientRect().height);
    try {
      assert.equal(height, 0, "a document being loaded has no previous height");
      assert.deepEqual(before, expected, "a blank frame is not a sighting");
    } finally { hold.resolve(); }
    assert.equal((await page.waitForResponse("**/cards/card-b/seen", { timeout: 8000 })).status(), 200);
    assert.ok(await page.locator(".body > iframe").isVisible());
    expected.push(update);
    assert.deepEqual(seen(), expected);
  }
});

// A protected Save belongs only with its masked fields and warning, even if a key invokes it from the back.
test("deck keeps protected Save on the face, not beside the ordinary reply", async (t) => {
  const { page } = await open(sizes[0]!, t, [card(secretCard())]);
  const keep = page.locator("[data-axr-keep]");
  const requests: string[] = [];
  page.on("request", (request) => { if (request.method() === "POST") requests.push(new URL(request.url()).pathname); });
  for (const field of await page.locator("[data-axr-secret]").all()) await field.fill(crypto.randomUUID());
  await page.locator("#axr-deck-thread").tap();
  await page.getByLabel("Reply to this card").waitFor({ timeout: 3000 });
  assert.ok(await page.getByRole("button", { name: "Don’t save" }).isVisible());
  assert.equal(await keep.isVisible(), false);
  await keep.evaluate((button: HTMLButtonElement) => button.click());
  await page.locator(".secret-fields").waitFor({ timeout: 3000 });
  await keep.waitFor({ timeout: 3000 });
  assert.deepEqual(requests, []);
});

// The choice carries the reply's words even on the front, so the draft must be disclosed there too.
test("deck shows and edits the draft that a choice or note will send", async (t) => {
  const { page, world } = await open(sizes[0]!, t, [card({ body: "<p>Enable the home route?</p>" }), second({
    body: "<p>Nightly runs are now enabled.</p>", actions: [], noteDone: { label: "Got it" },
  })]);
  for (const action of ["Approve", "Got it"]) {
    const words = action === "Approve" ? "Keep home Wi-Fi." : "Read the nightly report.";
    const draft = page.locator(".draft-cue");
    assert.equal(await draft.isVisible(), false);
    await page.locator("#axr-deck-thread").tap();
    await page.getByLabel("Reply to this card").fill(words);
    await page.locator(".thread-done").tap();
    await draft.waitFor({ timeout: 2500 });
    assert.ok((await draft.innerText()).includes(words));
    await draft.tap();
    assert.equal(await page.getByLabel("Reply to this card").inputValue(), words);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: action, exact: true }).tap();
    if (action === "Approve") {
      await titleBecomes(page, "Pick a pace");
      assert.ok(world().changes()[0]!.includes(`anything_else=${words}`));
    } else {
      await page.locator("#axr-empty").waitFor();
      assert.deepEqual(world().inputs().find(({ channel }) => channel === "inf:cards:note-done")?.values[2],
        { answers: [{ name: "anything_else", values: [], changed: true, written: words }] });
    }
  }
});

// The live Reply notice temporarily takes the New card slot, never the arrival itself.
test("deck restores a simultaneous new card notice when Reply expires", async (t) => {
  const { page, bump } = await open(sizes[0]!, t, [card({ awaiting: "answer", sentBackAt: 1796509200000 })]);
  await more(page);
  await page.locator('[data-tab="tasks"]').tap();
  bump((state) => { delete state.cards[0].awaiting; state.cards.push(second()); });
  const reply = page.locator("#axr-reply-pill");
  const arrival = page.locator("#axr-pill");
  await reply.waitFor({ timeout: 8000 });
  assert.equal(await arrival.isVisible(), false);
  assert.equal(await arrival.count(), 1, "the arrival is pending");
  await reply.waitFor({ state: "detached", timeout: 6500 });
  assert.ok(await arrival.isVisible());
  await arrival.tap();
  await titleBecomes(page, "Pick a pace");
});

// A merge may leave a question open. Celebration follows delivery, not eventual task closure.
test("deck celebrates a continuing local and hosted merge once each", async (t) => {
  const { page, bump } = await open(sizes[0]!, t);
  const celebration = page.locator('#axr-talk canvas[aria-label="First mate: celebrate"]');
  await more(page);
  for (const [index, delivery] of [{ landedMode: "fast-forward" }, { ci: "merged" }].entries()) {
    bump((state) => { state.channels = ["inf:tasks"]; state.board.tasks[index].delivery = delivery; });
    await celebration.waitFor({ timeout: 6000 });
    await celebration.waitFor({ state: "hidden", timeout: 4000 });
    const updated = page.waitForResponse("**/home");
    bump((state) => { state.board.tasks[index].closedReason = index === 0 ? "landed" : "merged"; });
    await (await updated).finished();
    assert.equal(await celebration.isVisible(), false);
  }
});
