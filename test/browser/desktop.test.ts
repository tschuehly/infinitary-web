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

// User report: "Why doesnt the web version scale to desktop?" Plan answers: the card takes the
// Mac's width from 1,024px, the card list sits beside it from 1,280px, the conversation docks
// from 1,600px; phones stay as they were.
test("a desktop window shows each card at its Mac width, with the list and conversation beside it", { timeout: 60000 }, async () => {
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
  });
  await using server = createServer(getRequestListener(app.fetch));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const browser = await firefox.launch();
  const measure = (page: import("playwright").Page) => page.evaluate(`(() => {
    const box = (selector) => { const r = document.querySelector(selector)?.getBoundingClientRect(); return r && { left: r.left, right: r.right, width: r.width }; };
    const svg = document.querySelector(".body figure svg");
    return {
      card: box("#axr-stage .card"), bar: box("#axr-bar"), foot: box("#axr-foot"), list: box("#axr-list"),
      listShown: !document.querySelector("#axr-list").hidden, sheet: box("#axr-sheet[open]"),
      drawing: svg && svg.getBoundingClientRect().width / 750,
      bodySize: getComputedStyle(document.querySelector(".body")).fontSize,
      overflow: document.documentElement.scrollWidth > innerWidth,
    };
  })()`) as Promise<{ card: { left: number; right: number; width: number }; bar: { left: number; right: number }; foot: { left: number; right: number }; list: { width: number } | null; listShown: boolean; sheet: { width: number } | null; drawing: number | null; bodySize: string; overflow: boolean }>;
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
    seen = await measure(page);
    assert.equal(seen.card.width, 800);
    assert.equal(seen.list?.width, 320, "the list is a 320px column");
    assert.ok(seen.list!.width + 16 <= seen.card.left - seen.bar.left, "the list sits left of the card");
    assert.ok(!seen.sheet, "the conversation is not docked below 1,600px");

    await page.getByRole("button", { name: "Next card" }).click();
    await page.waitForFunction(() => document.querySelector("#axr-stage .card")?.getAttribute("data-width") === "regular");
    assert.equal((await measure(page)).card.width, 560);
    await page.getByRole("button", { name: "Next card" }).click();
    await page.waitForFunction(() => document.querySelector("#axr-stage .card")?.getAttribute("data-width") === "full");
    assert.equal((await measure(page)).card.width, 1040);

    await page.setViewportSize({ width: 1800, height: 967 });
    await page.getByRole("button", { name: "Open the conversation" }).click();
    await page.waitForFunction(() => document.querySelector("#axr-sheet")?.hasAttribute("open"));
    seen = await measure(page);
    assert.equal(seen.sheet?.width, 400, "the conversation docks as a 400px column");
    assert.ok(seen.card.right <= 1800 - 400, "the card leaves the docked column clear");
    assert.equal(seen.overflow, false);
  } finally { await browser.close(); }

  const phoneBrowser = await firefox.launch();
  try {
    const phone = await phoneBrowser.newPage({ viewport: { width: 393, height: 851 }, colorScheme: "dark" });
    await phone.goto(url);
    await phone.locator(".body figure svg").first().waitFor();
    const seen = await measure(phone);
    assert.equal(seen.card.width, 393, "a phone's card still fills its width");
    assert.equal(seen.listShown, false);
    assert.equal(seen.bodySize, "16px", "a phone keeps its 16px text");
    assert.equal(seen.overflow, false);
  } finally { await phoneBrowser.close(); }
});
