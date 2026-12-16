import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { firefox } from "playwright";
import { sampleState } from "../sample.ts";
import { setUp } from "../support/app.ts";

const spilled = readFileSync(new URL("../fixtures/spilled-drawing.html", import.meta.url), "utf8");

// User report: "The layout still has a lof empty space, can we make it closer to infinitary on mac?"
// Approved plan: from 1,280px one 52px bar, a left rail of max(300px, 20vw) holding the card list over
// Activity, a card that fills the room up to 1,040px with its buttons always in view, and the
// Conversation as a right rail from 1,600px. Between 720px and 1,280px the Mac's card widths stay as they were.
test("a desktop window takes the Mac window frame: bar, rails, a card that fits", { timeout: 60000 }, async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "web-browser-fixture-"));
  const { app, write } = setUp(undefined, fixture.path);
  const state = sampleState();
  const [first, second] = state.cards as unknown as [Record<string, unknown>, Record<string, unknown>];
  write({
    ...state,
    cards: [
      { ...first, body: spilled },
      { ...second, id: "card-3-regular", width: "regular" },
      { ...second, id: "card-4-full", width: "full" },
    ],
    // Cards with no thread, so the widths are the card's own; thread.test.ts owns the thread beside a card.
    threads: {},
  });
  await using server = createServer(getRequestListener(app.fetch));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const browser = await firefox.launch();
  const measure = (page: import("playwright").Page) => page.evaluate(`(() => {
    const box = (selector) => { const r = document.querySelector(selector)?.getBoundingClientRect(); return r && { left: r.left, right: r.right, width: r.width, top: r.top, bottom: r.bottom }; };
    const svg = document.querySelector(".body figure svg");
    return {
      card: box("#axr-stage .card"), bar: box("#axr-bar"), foot: box("#axr-foot"), list: box("#axr-list"),
      activity: document.querySelector('[data-view="activity"]:not([hidden])') && box('[data-view="activity"]'),
      buttons: box("#axr-stage .card .actions"), barHeight: document.querySelector("#axr-bar").getBoundingClientRect().height, innerHeight,
      listShown: !document.querySelector("#axr-list").hidden, sheet: box("#axr-sheet[open]"),
      drawing: svg && svg.getBoundingClientRect().width / 750,
      bodySize: getComputedStyle(document.querySelector(".body")).fontSize,
      overflow: document.documentElement.scrollWidth > innerWidth,
      overflowY: document.documentElement.scrollHeight > innerHeight,
    };
  })()`) as Promise<{ card: { left: number; right: number; width: number }; bar: { left: number; right: number }; foot: { left: number; right: number; top: number; bottom: number }; list: { left: number; right: number; width: number } | null; activity: { left: number; width: number } | null; buttons: { right: number; width: number } & { top: number; bottom: number } | null; barHeight: number; innerHeight: number; listShown: boolean; sheet: { width: number } | null; drawing: number | null; bodySize: string; overflow: boolean; overflowY: boolean }>;
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, colorScheme: "dark" });
    await page.goto(url);
    await page.locator(".body figure svg").first().waitFor();
    let seen = await measure(page);
    assert.equal(seen.card.width, 800, "a card with no width is drawn as wide, 800px");
    assert.ok(seen.drawing! >= 0.95, `a 750px drawing shows at ${Math.round(seen.drawing! * 100)}%`);
    assert.equal(seen.bodySize, "14px", "a mouse desktop reads the Mac's 14px");
    assert.ok(Math.abs(seen.bar.left - (seen.card.left - 16)) <= 1 && Math.abs(seen.foot.right - (seen.card.right + 16)) <= 1, "bar and message box line up with the card's column");
    assert.equal(seen.listShown, false, "below 1,280px the list stays behind the count");

    await page.setViewportSize({ width: 1727, height: 967 });
    await page.waitForFunction(() => !document.querySelector("#axr-list")?.hasAttribute("hidden"));
    await page.waitForFunction(() => document.querySelector('[data-view="activity"]:not([hidden])'));
    seen = await measure(page);
    assert.equal(seen.barHeight, 52, "one 52px bar");
    assert.equal(seen.card.width, 1040, "the card fills the room up to 1,040px, whatever width the Mac gives it");
    const rail = Math.max(300, 1727 * 0.2);
    assert.ok(Math.abs(seen.list!.right - rail) <= 1, "the card list is the left rail, a fifth of the window wide");
    assert.ok(seen.activity && seen.activity.left === seen.list!.left && seen.activity.width === seen.list!.width, "Activity sits under the list in the same rail");
    assert.ok(seen.card.left >= rail, "the card sits right of the rail");
    assert.ok(seen.buttons && seen.buttons.bottom <= seen.foot.top, "the card's buttons stay in view above the message box");
    assert.ok(seen.foot.bottom <= seen.innerHeight && !seen.overflowY, "the page itself does not scroll");
    assert.ok(!seen.sheet, "the conversation is not docked below 1,600px");
    await page.screenshot({ path: process.env.WINDOW_SHOT ?? join(fixture.path, "wide.png") });

    await page.getByRole("button", { name: "Next card" }).click();
    await page.waitForFunction(() => document.querySelector("#axr-stage .card")?.getAttribute("data-width") === "regular");
    assert.equal((await measure(page)).card.width, 1040);

    await page.setViewportSize({ width: 1800, height: 967 });
    await page.getByRole("button", { name: "Open the conversation" }).click();
    await page.waitForFunction(() => document.querySelector("#axr-sheet")?.hasAttribute("open"));
    seen = await measure(page);
    assert.equal(seen.sheet?.width, 360, "the conversation docks as a right rail a fifth of the window wide");
    assert.ok(seen.card.right <= 1800 - 360, "the card leaves the docked rail clear");
    assert.equal(seen.overflow, false);
  } finally { await browser.close(); }

  const phoneBrowser = await firefox.launch();
  try {
    const phone = await phoneBrowser.newPage({ viewport: { width: 393, height: 851 }, colorScheme: "dark" });
    await phone.goto(url);
    await phone.locator(".body figure svg").first().waitFor();
    const seen = await measure(phone);
    // The approved phone deck needs two small, equal gutters for the stack edges.
    const width = phone.viewportSize()!.width;
    assert.ok(seen.card.left > 0 && seen.card.width >= width * .95, "the deck uses at least 95% of the phone");
    assert.equal(seen.card.left, width - seen.card.right, "the card is centred");
    assert.equal(seen.listShown, false);
    assert.equal(seen.bodySize, "16px", "a phone keeps its 16px text");
    assert.equal(seen.overflow, false);
  } finally { await phoneBrowser.close(); }
});
