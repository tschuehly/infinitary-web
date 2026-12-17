import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { chromium, type Page } from "playwright";
import { sampleState } from "../sample.ts";
import { setUp } from "../support/app.ts";

// User ask (the denser phone layout): "We don't use space efficiently yet ... the navigation, the first chat,
// the buttons take too much space ... think about what actually is the important things in the screen."
// The page above the card was 170px at 360px wide; the approved plan makes it one 44px row, 48px with its gap.
async function open(t: TestContext, width: number, height = 740): Promise<{ page: Page; url: string }> {
  const folder = mkdtempDisposableSync(join(tmpdir(), "web-deck-bar-"));
  const { app, write } = setUp(undefined, folder.path);
  const sample = sampleState();
  const [plan, note] = sample.cards;
  write({ ...sample, cards: [{ ...plan, model: "GPT-6.3 Astra" }, { ...note, model: "GPT-6 Sol" }] });
  // The page is served over http here, so a press carries the origin the app expects from its own https address.
  const server = createServer(getRequestListener((request, env) => {
    const headers = new Headers(request.headers);
    if (request.method !== "GET") headers.set("origin", `https://${headers.get("host")}`);
    return app.fetch(new Request(request, { headers }), env);
  }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    server.closeAllConnections();
    server.close();
    folder[Symbol.dispose]();
  });
  const page = await browser.newPage({ viewport: { width, height }, isMobile: true, hasTouch: true });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  await page.goto(url);
  await page.locator("#axr-stage .card").waitFor();
  return { page, url };
}
const top = (page: Page, selector: string) => page.locator(selector).evaluate((node) => node.getBoundingClientRect().top);

for (const width of [320, 360, 390, 412]) {
  test(`at ${width}px the card starts 48px from the top under one bar with 44px targets`, async (t) => {
    const { page } = await open(t, width);
    assert.equal(await top(page, "#axr-stage .card"), 48, "was 170px");
    assert.equal(await page.locator("#axr-bar").evaluate((bar) => bar.getBoundingClientRect().height), 48);
    for (const hidden of [".strip", "#axr-talk", "#axr-theme"]) assert.equal(await page.locator(hidden).isVisible(), false, `${hidden} waits in More`);
    const targets = await page.locator("#axr-bar .barrow button:visible").evaluateAll((buttons) => buttons.map((button) => {
      const { x, width, height } = button.getBoundingClientRect();
      return { name: button.getAttribute("aria-label"), x, width, height };
    }));
    assert.equal(targets.length, 6, "arrows, count, thread, put aside and More");
    assert.deepEqual([targets[0]!.name, targets[2]!.name, targets[4]!.name, targets[5]!.name], ["Previous card", "Next card", "Put aside", "More"]);
    for (const [at, one] of targets.entries()) {
      assert.ok(one.width >= 44 && one.height >= 44, `${one.name} is at least 44px`);
      if (targets[at + 1]) assert.ok(one.x + one.width <= targets[at + 1]!.x + 0.5, `${one.name} clears the next target`);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  });
}

test("the model line scrolls with the card and the bar stays put", async (t) => {
  const { page } = await open(t, 360);
  const line = page.locator("#axr-stage .head");
  assert.equal(await line.evaluate((node) => node.getBoundingClientRect().height), 22);
  assert.match(await line.innerText(), /GPT-6\.3 Astra/);
  const before = await top(page, "#axr-bar");
  await page.locator("#axr-stage .card").evaluate((card) => { card.scrollTop = 200; });
  assert.ok(await line.evaluate((node) => node.getBoundingClientRect().bottom) < 48, "the line left with the scroll");
  assert.equal(await top(page, "#axr-bar"), before);
  assert.equal(await page.locator("#axr-deck-title .deck-key").textContent(), "DEMO-10", "the bar keeps the card's key");
});

test("More opens over the page; Escape, an outside tap and Back close it, and a screen opens from it", async (t) => {
  const { page, url } = await open(t, 360);
  const more = page.locator("#axr-more-open");
  const shut = () => page.locator("#axr-bar.more-open").count();
  await more.tap();
  assert.equal(await more.getAttribute("aria-expanded"), "true");
  for (const shown of [".strip", "#axr-talk", "#axr-theme"]) assert.equal(await page.locator(shown).isVisible(), true);
  await page.keyboard.press("Escape");
  assert.equal(await shut(), 0);
  // Closing steps the history back, which drops focus a moment later; it must end on More.
  await page.waitForFunction(() => document.activeElement?.id === "axr-more-open");

  await more.tap();
  await page.touchscreen.tap(180, 600);
  assert.equal(await shut(), 0, "an outside tap closes it");
  assert.notEqual(await page.locator("#axr-stage .card").getAttribute("data-thread"), "open", "and presses nothing underneath");

  await more.tap();
  await page.goBack();
  assert.equal(await shut(), 0, "Back closes it");
  assert.equal(page.url(), url, "and stays on the same page");

  await more.tap();
  await page.locator('[data-tab="tasks"]').tap();
  assert.equal(await shut(), 0);
  await page.locator('[data-view="tasks"]').waitFor();
  assert.equal(new URL(page.url()).pathname, "/tasks");
  assert.equal(await page.locator("#axr-deck-title .deck-key").textContent(), "Tasks");
  assert.equal(await page.locator("#axr-pager").isVisible(), false, "the deck's arrows are for cards");
  await page.locator("[data-deck-home]").tap();
  await page.locator("#axr-stage .card").waitFor();
  assert.equal(new URL(page.url()).pathname, "/", "Home is one tap off the bar");
});

test("the count opens the list with put-aside cards unfolded and a tap restores one", async (t) => {
  const { page } = await open(t, 360);
  await page.locator("#axr-deck-aside").tap();
  await page.locator('#axr-stage .card[data-axr-id="card-2-note"]').waitFor();
  const count = page.locator("#axr-list-switch");
  assert.equal(await count.getAttribute("data-aside"), "1");
  assert.match(await count.getAttribute("aria-label") ?? "", /1 put aside/);
  assert.equal(await page.locator("#axr-more-open").isVisible(), true);
  await count.tap();
  assert.equal(await page.locator("#axr-list details.fold").evaluate((fold: HTMLDetailsElement) => fold.open), true);
  await page.locator('#axr-list .away [data-row-open="card-1-route"]').tap();
  await page.locator('#axr-stage .card[data-axr-id="card-1-route"]').waitFor();
  assert.equal(await count.getAttribute("data-aside"), null);
});

test("the one bar applies below 720px; from 720px the tabs stay in the row", async (t) => {
  const { page } = await open(t, 719);
  assert.equal(await page.locator("#axr-more-open").isVisible(), true);
  assert.equal(await page.locator(".strip").isVisible(), false);
  await page.setViewportSize({ width: 720, height: 740 });
  assert.equal(await page.locator("#axr-more-open").isVisible(), false);
  assert.equal(await page.locator(".strip").isVisible(), true);
});

test("a choice is drawn 34px high with 8px sides, touched at 44px, and wraps a long label", async (t) => {
  const { page } = await open(t, 360);
  await page.locator("#axr-stage .card").evaluate((card) => { card.scrollTop = card.scrollHeight; });
  const faces = await page.locator("#axr-stage .actions .choice").evaluateAll((buttons) => buttons.map((button) => {
    const style = getComputedStyle(button), reach = getComputedStyle(button, "::after");
    return { height: button.getBoundingClientRect().height, side: style.paddingLeft, touch: button.getBoundingClientRect().height + parseFloat(reach.top) * -2 };
  }));
  assert.ok(faces.length >= 3);
  for (const face of faces) {
    assert.equal(face.height, 34);
    assert.equal(face.side, "8px");
    assert.equal(face.touch, 44);
  }
  await page.locator("#axr-stage .actions .choice").first().evaluate((button) => { button.textContent = "A very long choice label that cannot fit on one line of a narrow phone"; });
  assert.ok(await page.locator("#axr-stage .actions .choice").first().evaluate((button) => button.getBoundingClientRect().height > 34 && button.getBoundingClientRect().right <= innerWidth), "it wraps inside the screen");
});
