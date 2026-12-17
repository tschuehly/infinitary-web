import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { chromium, type Page } from "playwright";
import { sampleState } from "../sample.ts";
import { setUp } from "../support/app.ts";

// User request: "Make the crewmate thread chat in infinitary-web side panel like in the mac app", and on a
// phone the approved deck flips to the thread with the field immediately below the last line. The Mac (CardThread, threadGeometry) draws the thread
// as a column beside the card in the same container, 40% of the room held between 288 and 360px, with the
// reply field and the card's choices at its foot; Collapse thread folds it into the card's latest line, and any
// new line opens it again.
const thread = [
  { who: "captain", at: "2026-12-05T21:40:00.000Z", text: "Which route is less work to keep running?" },
  { who: "crewmate", at: "2026-12-05T21:52:00.000Z", text: "Both routes take the same effort." },
  { who: "captain", at: "2026-12-05T21:58:00.000Z", text: "Can the phone keep its place in the list?" },
  { who: "crewmate", at: "2026-12-05T22:00:00.000Z", text: "Yes: the page remembers it on each device." },
];

type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number };
const box = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((node) => {
    const r = node.getBoundingClientRect();
    return r.width || r.height ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } : null;
  }) as Promise<Box | null>;
const overflows = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > innerWidth);

test("a card's thread opens beside it on a wide window and on the back of a phone card", { timeout: 60000 }, async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "web-thread-"));
  const { app, write } = setUp(undefined, fixture.path);
  const lines = [...thread];
  write({ ...sampleState(), threads: { "card-1-route": lines } });
  // The author answers on the Mac; the page reads it when it comes back online, as on the Mac's thread event.
  const answer = (text: string) => {
    lines.push({ who: "crewmate", at: "2026-12-05T22:05:00.000Z", text });
    write({ ...sampleState(), threads: { "card-1-route": lines } });
  };
  await using server = createServer(getRequestListener(app.fetch));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
    await page.goto(url);
    await page.locator(".thread-list .msg").first().waitFor();
    const card = (await box(page, "#axr-stage .card"))!;
    const column = (await box(page, "#axr-stage .thread"))!;
    const face = (await box(page, "#axr-stage .face"))!;
    // The rail is max(300px, 20% of 1,440px) = 300px, so the room is 1,140px and 40% of it is over 360px.
    assert.equal(column.width, 360, "the thread column is the Mac's widest, 360px");
    assert.ok(Math.abs(column.right - (card.right - 1)) <= 1 && Math.abs(column.left - face.right) <= 1, "the column sits inside the card's own border, right of its face");
    assert.ok(face.width >= 400, `the card keeps the Mac's 400px at least, here ${face.width}px`);
    assert.deepEqual(await page.locator(".thread-list .msg .who").allTextContents(), ["you", "crew", "you", "crew"], "each line says who wrote it, as the Mac does");
    const field = (await box(page, "#axr-stage [data-axr-reply]"))!;
    const approve = (await box(page, "#axr-stage [data-axr-default]"))!;
    assert.ok(field.left >= column.left && approve.left >= column.left && field.top > column.top, "the reply field and the choices sit at the thread's foot");
    assert.equal(await page.locator(".thread-cue").isVisible(), false, "no latest line while the thread shows");

    await page.getByRole("button", { name: "Collapse thread" }).click();
    assert.equal(await box(page, "#axr-stage .thread"), null, "Collapse thread puts the column away");
    const cue = page.locator(".thread-cue");
    assert.equal(await cue.getAttribute("aria-label"), "Show thread, 4 messages");
    assert.match(await cue.innerText(), /crew\s+Yes: the page remembers it on each device\.\s+4 messages/, "the latest line says who wrote last, what and how many");
    assert.equal((await box(page, "#axr-stage .card"))!.width, 1040, "the card takes back its own width");
    const head = (await box(page, "#axr-stage .head"))!;
    const opener = (await box(page, "#axr-stage .thread-open"))!;
    assert.ok(opener.top >= head.top - 6 && opener.bottom <= head.bottom + 6, "the thread's icon sits in the card's head row");
    assert.ok((await box(page, "#axr-stage [data-axr-reply]"))!.top > (await box(page, ".thread-cue"))!.bottom, "the reply field returns under the latest line");

    answer("I will start with the tailnet.");
    await page.evaluate(() => dispatchEvent(new Event("online")));
    await page.locator("#axr-stage .thread").waitFor();
    assert.equal(await page.locator(".thread-list .msg").count(), 5, "a new line opens the thread again");

    await page.keyboard.press("Control+Backslash");
    assert.equal(await box(page, "#axr-stage .thread"), null, "the Mac's key for the thread collapses it");
    await page.keyboard.press("Control+Backslash");
    assert.ok(await page.locator("#axr-stage .thread").isVisible(), "and opens it again");

    // Without the left rail, 1,100px leaves 440px for 40%, so the column is 360px again, and the pair fits.
    await page.setViewportSize({ width: 1100, height: 900 });
    assert.equal((await box(page, "#axr-stage .thread"))!.width, 360);
    assert.ok((await box(page, "#axr-stage .face"))!.width >= 400);
    assert.equal(await overflows(page), false);

    await page.getByRole("button", { name: "Next card" }).click();
    await page.waitForFunction(() => document.querySelector("#axr-stage .card")?.getAttribute("data-axr-id") === "card-2-note");
    assert.equal(await box(page, "#axr-stage .thread"), null, "a card with no thread has no column");
    assert.equal(await page.locator(".thread-cue").isVisible(), false, "and no latest line");
  } finally { await browser.close(); }

  const phoneBrowser = await chromium.launch();
  try {
    const phone = await phoneBrowser.newPage({ viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true, colorScheme: "dark" });
    await phone.goto(url);
    await phone.locator("#axr-stage .card").waitFor();
    assert.equal(await box(phone, "#axr-stage .thread"), null, "on a phone the card shows first, its thread behind the latest line");
    // Captain on the phone pictures: "an icon is missing to open the thread on mobile".
    const opener = (await box(phone, "#axr-stage .thread-open"))!;
    assert.ok(opener && opener.top >= 0 && opener.bottom <= 851, "the thread's icon shows in the card's head without scrolling");
    assert.equal(await phone.locator("#axr-stage .thread-open").innerText(), "5", "it carries the message count");
    // Captain: "can you make the thread icon sticky": it stays under the top bar while the card scrolls.
    const front = (await box(phone, "#axr-stage .card"))!;
    const position = await phone.locator(".card").evaluate((card) => card.scrollTop = card.scrollHeight);
    const bar = (await box(phone, "#axr-bar"))!;
    const pinned = (await box(phone, "#axr-stage .thread-open"))!;
    assert.ok(position > 300 && await phone.locator(".card").evaluate((card) => card.scrollTop > 100), "the body scrolled");
    assert.ok(pinned.top >= bar.bottom && pinned.top - bar.bottom <= 24 && pinned.right <= 393, `the icon stays just under the bar, ${pinned.top - bar.bottom}px below it`);
    await phone.locator("#axr-stage .thread-open").tap();
    const waitForFlip = () => phone.locator(".card").evaluate(async (card) => { for (const animation of card.getAnimations()) await animation.finished; });
    await waitForFlip();
    const back = (await box(phone, "#axr-stage .card"))!;
    assert.deepEqual(back, front, "both sides share the deck frame");
    const last = (await box(phone, ".msg:last-child p"))!;
    const reply = (await box(phone, "[data-axr-reply]"))!;
    assert.ok(reply.top >= last.bottom && reply.top <= last.bottom + 16);
    assert.ok((await box(phone, ".card .actions"))!.top >= reply.bottom);
    assert.equal(await phone.locator("#axr-stage .face").isVisible(), false);
    assert.equal(await phone.locator(".thread-list .msg").count(), 5);
    for (const selector of ["#axr-stage .thread-list", "#axr-stage [data-axr-reply] textarea", "#axr-stage [data-axr-default]", "#axr-stage .thread-done"]) {
      const part = (await box(phone, selector))!;
      assert.ok(part && part.left >= 0 && part.right <= 393 && part.top >= 0 && part.bottom <= 851, `${selector} is on screen on the back`);
    }
    assert.equal(await overflows(phone), false);

    await phone.locator("#axr-stage .thread-done").tap();
    await waitForFlip();
    assert.equal(await box(phone, "#axr-stage .thread"), null, "Card returns to the front");
    assert.ok(await phone.locator("#axr-stage .face").isVisible());
    await phone.locator("#axr-stage .thread-cue").tap();
    await waitForFlip();
    assert.ok(await phone.locator("#axr-stage .thread").isVisible(), "the latest line at the card's foot opens it too");
    await phone.locator("#axr-stage .thread-done").tap();
    await waitForFlip();

    answer("The phone list is kept too.");
    await phone.evaluate(() => dispatchEvent(new Event("online")));
    await phone.locator("#axr-stage .thread-open.unread").waitFor();
    assert.ok(await phone.locator(".face").isVisible(), "an answer marks the speech pill without taking over");
    assert.equal(await phone.locator(".thread-list .msg").count(), 6);
    assert.equal(await phone.locator("#axr-stage .thread-open").innerText(), "6", "the head's count follows the thread");
  } finally { await phoneBrowser.close(); }
});

// Web refusal report: a failed reply needs a visible reason even on top of the phone thread.
test("reply feedback stays visible in the open phone thread without covering its messages", async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "web-thread-"));
  let expired = false;
  const { app, write } = setUp(() => expired
    ? { allow: false, signIn: true, reason: "sign in" } : { allow: true, via: "lan" }, fixture.path);
  write({ ...sampleState(), threads: { "card-1-route": thread } });
  await using server = createServer(getRequestListener(app.fetch));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 796 }, isMobile: true, hasTouch: true });
    await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
    await page.locator(".thread-open").tap();
    await page.locator("[data-axr-reply] textarea").fill("Does this work on a tablet?");
    expired = true;
    await page.locator("[data-axr-reply] .send").tap();
    const notice = page.locator("#axr-status");
    await notice.waitFor();
    assert.ok(await notice.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === node;
    }), "the back must not hide the submission result");
    assert.ok((await box(page, "#axr-status"))!.bottom <= (await box(page, ".thread-list"))!.top);
    assert.match(await notice.innerText(), /sign in/i);
  } finally { await browser.close(); }
});
