import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { setUp } from "./support/app.ts";

const script = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

// User request: "i want to swipe left right between cards" without breaking scrolling or typing.
test("horizontal card gestures page in both directions without losing answers or taking over other gestures", async (t) => {
  const { app } = setUp();
  const html = await (await app.request("/", { headers: { accept: "text/html" } })).text();
  const { window } = new JSDOM(html, { url: "https://mac:8443/", runScripts: "outside-only" });
  t.after(() => window.close());
  Object.assign(window, {
    fetch: (path: string, init?: RequestInit) => app.request(path, init),
    EventSource: class { addEventListener() {} },
  });
  window.eval(script);
  const $ = <T extends Element = HTMLElement>(selector: string) => window.document.querySelector<T>(selector)!;
  const point = (clientX: number, clientY: number, identifier = 1) => ({ clientX, clientY, identifier }) as Touch;
  const send = (target: Element, type: string, touches: Touch[], changedTouches = touches) => {
    const event = new window.TouchEvent(type, { bubbles: true, cancelable: true, touches, changedTouches });
    target.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false);
  };
  const swipe = (target: Element, dx: number, dy: number) => {
    const start = point(180, 300);
    const end = point(start.clientX + dx, start.clientY + dy);
    send(target, "touchstart", [start]);
    send(target, "touchmove", [end]);
    send(target, "touchend", [], [end]);
  };
  const title = () => $("#axr-stage h1");
  const shown = () => $("#axr-stage .card").dataset.axrId;
  const count = () => $("#axr-pager .count").textContent;
  const waitForSecond = async () => {
    const deadline = Date.now() + 5000;
    while (shown() !== "card-2-note") {
      assert.ok(Date.now() < deadline, "left swipe should show the next card");
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const pick = $<HTMLInputElement>("#axr-stage input[type=radio]");
  const reply = $<HTMLTextAreaElement>("[data-axr-reply] textarea");
  const composer = $<HTMLTextAreaElement>("#axr-message textarea");
  pick.click();
  reply.value = "Keep my card answer";
  composer.value = "Keep my message";
  for (const field of [reply, composer]) field.dispatchEvent(new window.Event("input", { bubbles: true }));

  for (const [target, dx, dy] of [
    [title(), 140, 0], // first-card bound
    [title(), -25, 0], // too short
    [title(), -100, -180], // vertical scroll
    [title(), -100, -90], // ambiguous diagonal
    [pick.closest("label")!, -140, 0],
    [reply, -140, 0],
    [composer, -140, 0],
  ] as const) {
    swipe(target, dx, dy);
    assert.equal(count(), "1/2");
  }
  const start = point(180, 300), end = point(40, 300);
  send(title(), "touchstart", [start]);
  send(title(), "touchcancel", [], [start]);
  send(title(), "touchend", [], [end]);
  assert.equal(count(), "1/2");
  send(title(), "touchstart", [start]);
  send(title(), "touchstart", [start, point(200, 320, 2)]);
  send(title(), "touchend", [], [end]);
  assert.equal(count(), "1/2");

  swipe(title(), -140, 0);
  await waitForSecond();
  assert.equal(count(), "2/2");
  swipe(title(), -140, 0);
  assert.equal(count(), "2/2");
  swipe($('main[data-view="home"]'), 140, 0);
  assert.equal(shown(), "card-1-route");
  assert.equal(count(), "1/2");
  assert.equal(pick.checked, true);
  assert.equal(reply.value, "Keep my card answer");
  assert.equal(composer.value, "Keep my message");
  assert.equal(reply, $("[data-axr-reply] textarea"));
});
