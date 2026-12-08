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

const drawing = readFileSync(new URL("../fixtures/styled-drawing.html", import.meta.url), "utf8");

// User report, with a phone screenshot: "The diagrams are not visible".
test("a card's drawing shows its colors and fits a phone's width", { timeout: 30000 }, async () => {
  using fixture = mkdtempDisposableSync(join(tmpdir(), "web-browser-fixture-"));
  const { app, write } = setUp(undefined, fixture.path);
  const state = sampleState();
  write({ ...state, cards: [{ ...state.cards[0]!, body: drawing }] });
  await using server = createServer(getRequestListener(app.fetch));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await firefox.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 393, height: 851 }, colorScheme: "dark" });
    await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
    await page.locator(".body figure svg").waitFor();
    const seen = await page.evaluate(`(() => {
      const figure = document.querySelector(".body figure"), svg = figure.querySelector("svg");
      const token = (name) => {
        const probe = figure.appendChild(document.createElement("i"));
        probe.style.color = "var(" + name + ")";
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      };
      const fill = (selector) => getComputedStyle(svg.querySelector(selector)).fill;
      return {
        box: [fill("rect.b"), token("--bg-2")],
        label: [fill("text.t"), token("--fg-1")],
        drawing: svg.getBoundingClientRect().width,
        room: figure.clientWidth,
      };
    })()`) as { box: string[]; label: string[]; drawing: number; room: number };
    assert.equal(seen.box[0], seen.box[1], "box fill");
    assert.equal(seen.label[0], seen.label[1], "label fill");
    assert.ok(seen.drawing <= seen.room, `the drawing is ${seen.drawing}px wide in ${seen.room}px`);
  } finally { await browser.close(); }
});
