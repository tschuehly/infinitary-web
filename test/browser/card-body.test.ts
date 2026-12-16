import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { chromium } from "playwright";
import { sampleState } from "../sample.ts";
import { setUp } from "../support/app.ts";

async function open(t: TestContext, body: string) {
  const folder = mkdtempDisposableSync(join(tmpdir(), "web-card-body-"));
  t.after(() => folder[Symbol.dispose]());
  const { app, write } = setUp(undefined, folder.path);
  const state = sampleState();
  write({ ...state, cards: [{ ...state.cards[1]!, body }] });
  const server = createServer(getRequestListener(app.fetch));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  return page;
}

// Phone report: the 20% result column split “Passed” mid-word in this validation table.
test("phone rows give each value its heading and full width; a wider view keeps columns", async (t) => {
  const page = await open(t, `<table style="table-layout:fixed;overflow-wrap:anywhere">
    <colgroup><col style="width:32%"><col style="width:20%"><col style="width:48%"></colgroup>
    <thead><tr><th>Scenario</th><th>Result</th><th>Evidence</th></tr></thead>
    <tbody><tr><td>Save, retry or decline</td><td style="font-family:var(--font-mono)">✓ Passed live</td>
    <td>A disposable receiver got the exact edited multiline value. Decline sent no answers.</td></tr>
    <tr><td>Check the current request</td><td>✓ Passed live</td><td>The server rejected 16 invalid requests.</td></tr></tbody></table>`);
  const table = page.locator(".body table");
  const cells = table.locator("td");
  await cells.first().waitFor();
  const boxes = () => cells.evaluateAll((nodes) => nodes.map((node) => {
    const { top, bottom, width } = node.getBoundingClientRect();
    return { top, bottom, width, label: getComputedStyle(node, "::before").content };
  }));
  const phone = await boxes();
  assert.ok(phone.every(({ width, top }, i) => width >= 300 && (!i || top >= phone[i - 1]!.bottom)), "six full-width values in reading order");
  assert.deepEqual(phone.map((cell) => cell.label), ['"Scenario"', '"Result"', '"Evidence"', '"Scenario"', '"Result"', '"Evidence"']);
  assert.equal(await table.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
  await page.setViewportSize({ width: 1040, height: 900 });
  const wide = await boxes();
  assert.ok(wide.slice(0, 3).every((cell) => cell.top === wide[0]!.top && cell.label === "none"));
  assert.ok(await table.getByRole("columnheader", { name: "Result" }).isVisible());
});

// Phone report: the right edge of a 356px notification prototype disappeared inside a card.
test("a sealed phone preview uses the available width and keeps its rightmost control in reach", async (t) => {
  const page = await open(t, `<figure><style>
    .wrap{display:flex;flex-wrap:wrap}.phone{flex:0 0 auto;width:356px;height:740px;padding:10px;border-radius:44px;background:#0b0d14}
    .screen{height:100%;overflow:hidden;background:var(--bg-2);text-align:right}</style>
    <div class="wrap"><div class="phone"><div class="screen"><button>Notifications</button></div></div></div></figure>
    ${sampleState().cards[0]!.body}`);
  const frame = page.frameLocator(".body iframe");
  const phone = frame.locator(".phone");
  await phone.waitFor();
  const box = (await phone.boundingBox())!;
  const room = await page.locator("#axr-stage .card").evaluate((card) => card.clientWidth);
  assert.ok(box.width >= room - 16 && box.x >= 0 && box.x + box.width <= 360, JSON.stringify(box));
  assert.equal(await frame.locator(".body").evaluate((body) => body.scrollWidth <= body.clientWidth), true);
  await frame.getByRole("button", { name: "Notifications" }).tap();
  assert.equal(await frame.getByRole("button", { name: "Notifications" }).evaluate((node) => node === document.activeElement), true);
  assert.equal(await frame.getByText("nothing on the internet").evaluate((cell) => getComputedStyle(cell, "::before").content), '"Security"');
});
