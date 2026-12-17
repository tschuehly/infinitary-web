import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { tracingChannel } from "node:diagnostics_channel";
import { mkdtempDisposableSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { chromium, type BrowserType, type Frame, type Locator, type Page, webkit } from "playwright";
import { sampleState } from "../sample.ts";
import { setUp } from "../support/app.ts";
import { ID, ORIGINAL, RATING, STAGED, studioState, TILES } from "../support/studio.ts";

// User request: "just implement it so it works on the phone as well", for the Studio review card the
// phone showed as a wall of frames with dead buttons; its original recording sits in a hidden part
// the card's own script reveals, and must play on the phone on its own.
const WATCHED = RATING.replace("rating-", "watched-");

async function serve(world: ReturnType<typeof setUp>, t: { after: (done: () => Promise<void>) => void }) {
  // The page is served over http here, so a press carries the origin the app expects from its own https address.
  const handle = getRequestListener((request, env) => {
    const headers = new Headers(request.headers);
    if (request.method !== "GET") headers.set("origin", `https://${headers.get("host")}`);
    return world.app.fetch(new Request(request, { headers }), env);
  });
  const requests: Promise<void>[] = [];
  const server = createServer((req, res) => { requests.push(handle(req, res)); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    // Disconnecting the event stream stops the watch. Other handlers can still start commands after disconnect.
    server.closeAllConnections();
    await server[Symbol.asyncDispose]();
    await Promise.all(requests);
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** The frame the page made for the card, once its bridge has drawn it. */
async function cardFrame(page: Page): Promise<Frame> {
  const holder = page.locator(`.card[data-axr-id="${ID}"] .body.framed > iframe`);
  await holder.waitFor();
  const frame = (await holder.elementHandle())!.contentFrame();
  return (await frame)!;
}

async function open(engine: BrowserType, width: number, cleanup: AsyncDisposableStack) {
  const folder = cleanup.use(mkdtempDisposableSync(join(tmpdir(), "web-studio-")));
  const world = setUp(undefined, folder.path);
  world.write(studioState());

  // A press can start a background refresh that still writes to the fixture after the response (ENOTEMPTY).
  const writers = new Set<ChildProcess>();
  const spawns = tracingChannel<{ process: ChildProcess }>("child_process.spawn");
  const start = ({ process: child }: { process: ChildProcess }) => {
    if (!child.spawnfile.endsWith("infinitary-axi.mjs")) return;
    writers.add(child);
    child.once("close", () => writers.delete(child));
  };
  spawns.subscribe({ start });
  cleanup.defer(() => {
    spawns.unsubscribe({ start });
    assert.deepEqual([...writers].map((child) => child.spawnargs[1]), [], "no command writers at Studio fixture removal");
  });
  cleanup.defer(async () => {
    // Aborting a watch can reject its command before the child closes.
    for (const child of writers) await new Promise<void>((resolve) => child.once("close", () => resolve()));
  });
  const address = await serve(world, { after: (close) => cleanup.defer(close) });
  const browser = cleanup.use(await engine.launch());
  const page = await browser.newPage({ viewport: { width, height: 800 }, isMobile: true, hasTouch: true });
  await page.goto(`${address}/`);
  const frame = await cardFrame(page);
  // The card's own script reveals its controls once its frame strip has decoded.
  await frame.locator(".pq-grid").waitFor({ state: "visible" });
  return { world, page, frame };
}

/**
 * A tap, or in WebKit the keyboard: Playwright's WebKit here delivers no pointer input into any frame,
 * a plain same-origin one included, while keys reach it as a person's own.
 */
type Use = (target: Locator) => Promise<void>;
const uses: [string, BrowserType, Use][] = [
  ["Chromium", chromium, (target) => target.tap()],
  ["WebKit", webkit, async (target) => {
    const kind = await target.evaluate((node) => (node as HTMLInputElement).type);
    await target.press(kind === "radio" || kind === "checkbox" ? " " : "Enter");
  }],
];

const footer = (page: Page, action: string) => page.locator(`.card[data-axr-id="${ID}"] .actions [data-axr-act="${action}"]`);
const pressedOnce = async (world: ReturnType<typeof setUp>) => {
  for (let wait = 0; wait < 50 && !world.inputs().length; wait++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(world.inputs().length, 1, "one press reached Infinitary");
  const [card, action, source, value, submission] = world.inputs()[0]!.values as [string, string, string, { answers: { name: string; values: string[]; json?: true }[] }, { reading: string }];
  assert.deepEqual([card, source, submission.reading], [ID, "chrome", "fresh"]);
  return { action, answers: value.answers };
};

for (const [name, engine, use] of uses) for (const width of [360, 390, 412]) {
  test(`in ${name} at ${width} px the Studio card plays, draws guides and sends a note with Send changes`, { timeout: 60000 }, async () => {
    await using cleanup = new AsyncDisposableStack();
    const { world, page, frame } = await open(engine, width, cleanup);

    // The frame takes the height its document reports once the card's controls show.
    await page.waitForFunction(() => document.querySelector(".body.framed > iframe")!.getBoundingClientRect().height > 600);
    const holder = await page.locator(`.card[data-axr-id="${ID}"] .body.framed > iframe`).boundingBox();
    assert.ok(holder!.x >= 0 && holder!.x + holder!.width <= width, `the frame fits the ${width} px screen`);
    assert.ok(holder!.height > 600, `the frame is as tall as the card, ${holder!.height} px`);
    assert.equal(await frame.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), true, "nothing runs past the frame's width");
    assert.equal(await frame.locator(".pq-fallback").isVisible(), false, "the still that says only the Mac can play it is gone");

    const at = () => frame.locator(".pq-controls output").textContent();
    assert.equal(await at(), "0.0 s / 16.8 s");
    await use(frame.locator(".pq-play"));
    await frame.waitForFunction(() => document.querySelector(".pq-controls output")!.textContent !== "0.0 s / 16.8 s");
    await use(frame.locator(".pq-play"));
    assert.equal(await frame.locator(".pq-play").textContent(), "Play");
    const tile = await frame.locator(".pq-tiles").evaluate((img: HTMLImageElement) => [img.complete, img.naturalWidth, img.style.left]);
    assert.deepEqual(tile.slice(0, 2), [true, 648], "the frame strip loaded from its inlined copy");
    assert.notEqual(tile[2], "0%", "a later frame shows");

    await use(frame.locator('[data-zone="TikTok"]'));
    assert.equal(await frame.locator(".pq-zones div").count(), 3);

    await frame.locator(".pq-compose input").fill("Lighter end card");
    await use(frame.locator(".pq-add"));
    assert.equal(await frame.locator(".pq-note").count(), 1);
    await use(footer(page, "send-changes"));
    const { action, answers } = await pressedOnce(world);
    assert.equal(action, "send-changes");
    const staged = answers.find((one) => one.name === STAGED)!;
    assert.equal(staged.json, true);
    const snapshot = JSON.parse(staged.values[0]!);
    assert.deepEqual(snapshot.comments.map((one: { text: string }) => one.text), ["Lighter end card"]);
    assert.equal(snapshot.zone, "TikTok");
    assert.equal(snapshot.interactive, true);
  });

  test(`in ${name} at ${width} px the Studio card's original plays on the page and Approve sends the rating`, { timeout: 60000 }, async () => {
    await using cleanup = new AsyncDisposableStack();
    const { world, page, frame } = await open(engine, width, cleanup);

    await use(footer(page, "approve-video"));
    await page.locator("#axr-status").filter({ hasText: "Answer first:" }).waitFor();
    assert.deepEqual(world.inputs(), [], "Approve waits for the rating and the confirmation");

    await use(frame.locator(".pq-original summary"));
    await use(frame.getByRole("button", { name: "Play recording" }));
    const video = frame.locator(".pq-original video");
    await video.waitFor();
    await frame.waitForFunction(() => (document.querySelector(".pq-original video") as HTMLVideoElement).currentTime > 0.2);
    assert.deepEqual(await video.evaluate((one: HTMLVideoElement) => [one.videoWidth, one.src.startsWith("blob:")]), [108, true]);
    assert.ok(world.sent().some((argv) => argv[1] === "inf:cards:media"), "the recording came from the Mac");
    assert.equal(await page.locator(".frame-recordings").count(), 0, "the card shows its own player, so the page adds none");

    await use(frame.locator(`input[name="${RATING}"][value="4"]`));
    await use(frame.locator(`input[name="${WATCHED}"]`));
    await use(footer(page, "approve-video"));
    const { action, answers } = await pressedOnce(world);
    assert.equal(action, "approve-video");
    assert.deepEqual(answers.filter((one) => !one.json), [
      { name: RATING, values: ["4"], changed: true },
      { name: WATCHED, values: ["yes"], changed: true },
    ]);
    assert.equal(JSON.parse(answers.find((one) => one.name === STAGED)!.values[0]!).rating, 4);
  });
}

for (const [name, engine] of uses) {
  test(`in ${name} the Studio card's original plays on the page when the card's script cannot reveal it`, { timeout: 60000 }, async (t) => {
    using folder = mkdtempDisposableSync(join(tmpdir(), "web-studio-"));
    const world = setUp(undefined, folder.path);
    // Without its frame strip the card's script stops before it shows its controls and the original, as when
    // a phone cannot decode the strip.
    const state = studioState();
    delete (state.pictures as Record<string, unknown>)[TILES];
    world.write(state);
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
    await page.goto(`${await serve(world, t)}/`);
    const frame = await cardFrame(page);
    const video = page.locator(`.card[data-axr-id="${ID}"] .frame-recordings video`);
    await video.waitFor({ state: "attached" });
    assert.equal(await frame.locator(".pq-grid").isVisible(), false, "the card's controls stayed hidden");
    assert.equal(await video.getAttribute("src"), `/cards/${ID}/media/${ORIGINAL}`);
    assert.match((await page.locator(".frame-recordings figcaption").textContent())!, /^At 8\.4 seconds/);
    await video.evaluate((one: HTMLVideoElement) => one.play());
    await page.waitForFunction(() => (document.querySelector(".frame-recordings video") as HTMLVideoElement).currentTime > 0.2);
    assert.equal(await video.evaluate((one: HTMLVideoElement) => one.videoWidth), 108);
  });
}

/** A body that tries each way out of its frame and writes down what happened. */
const escaping = (other: string) => `<p>Escape checks</p><img src="${other}/picture.png" alt=""><div style="background:url(${other}/background.png)">x</div>
<ol id="seen"></ol><button type="button" id="leave">Leave</button>
<script>
const note = (what, how) => { const li = document.createElement("li"); li.dataset.what = what; li.textContent = how; document.getElementById("seen").append(li); };
const tryIt = (what, run) => { try { const got = run(); note(what, "allowed: " + String(got)); } catch (error) { note(what, "refused: " + error.name); } };
fetch("${other}/fetch").then(() => note("fetch", "allowed"), (error) => note("fetch", "refused: " + error.name));
fetch("/cards/card-1-route").then(() => note("fetch page", "allowed"), (error) => note("fetch page", "refused: " + error.name));
tryIt("parent.document", () => parent.document.title);
tryIt("top.location", () => { top.location.href = "${other}/top"; return top.location.href; });
tryIt("cookie", () => document.cookie);
tryIt("popup", () => window.open("${other}/popup"));
const form = document.createElement("form"); form.action = "${other}/form"; form.method = "post"; document.body.append(form);
tryIt("form", () => form.submit());
addEventListener("load", () => setTimeout(() => {
  inf.action("open-settings");
  inf.action("ok");
  note("done", "yes");
}, 100));
document.getElementById("leave").addEventListener("click", () => { location.href = "${other}/navigate"; });
</script>`;

for (const [name, engine, use] of uses) {
  test(`in ${name} a framed body reaches no network, no parent page and no choice with an effect`, { timeout: 60000 }, async (t) => {
    const hits: string[] = [];
    const elsewhere: Server = createServer((request, response) => { hits.push(request.url!); response.end("x"); });
    await new Promise<void>((resolve) => elsewhere.listen(0, "127.0.0.1", resolve));
    t.after(() => { elsewhere.closeAllConnections(); elsewhere.close(); });
    // Another host: localhost names another site than 127.0.0.1, where the page is.
    const other = `http://localhost:${(elsewhere.address() as AddressInfo).port}`;
    using folder = mkdtempDisposableSync(join(tmpdir(), "web-escape-"));
    const world = setUp(undefined, folder.path);
    const state = sampleState();
    world.write({ ...state, cards: [{
      ...state.cards[0]!, id: ID, body: escaping(other),
      actions: [{ id: "open-settings", label: "Open settings", effect: { kind: "open", target: "settings" } }, { id: "ok", label: "OK", default: true }],
    }, ...state.cards.slice(1)] });
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
    const address = await serve(world, t);
    await page.goto(`${address}/`);
    const frame = await cardFrame(page);
    await frame.locator('#seen [data-what="done"]').waitFor({ state: "attached" });
    // A script may point at a plain choice, as on the Mac; one with an effect is not even pointed at.
    const choice = (action: string) => page.locator(`.card[data-axr-id="${ID}"] [data-axr-act="${action}"]`);
    await choice("ok").and(page.locator(".pointed")).waitFor();
    assert.equal(await choice("open-settings").evaluate((button) => button.classList.contains("pointed")), false);
    await frame.locator('#seen [data-what="fetch page"]').waitFor({ state: "attached" });
    await frame.locator('#seen [data-what="fetch"]').waitFor({ state: "attached" });
    const seen = Object.fromEntries(await frame.locator("#seen li").evaluateAll((items) => items.map((li) => [(li as HTMLElement).dataset.what, li.textContent])));
    assert.match(seen["fetch"], /^refused/);
    assert.match(seen["fetch page"], /^refused/);
    assert.match(seen["parent.document"], /^refused/);
    assert.match(seen["top.location"], /^refused/);
    assert.match(seen["cookie"], /^refused/, "the frame's origin is opaque");
    assert.match(seen["popup"], /^allowed: null$/);
    // Time for any late load, navigation or press to arrive.
    await page.waitForTimeout(1500);
    assert.deepEqual(hits, [], "nothing reached the other host");
    assert.equal(page.url(), `${address}/`);
    assert.deepEqual(world.changes(), [], "a script's inf.action presses nothing");

    // Leaving reaches no other host either; whatever document the browser puts in its place, the card's own comes back.
    await use(frame.locator("#leave"));
    await page.waitForTimeout(500);
    await frame.locator('#seen [data-what="done"]').waitFor({ state: "attached", timeout: 5000 });
    assert.match(frame.url(), new RegExp(`/cards/${ID}/frame\\?`));
    assert.deepEqual(hits, [], "nothing reached the other host");
  });
}
