/** The phone page must keep the compact top navigation and bottom input visible, without a floating button. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { listen, setUp } from "./support/app.ts";
import { sampleState } from "./sample.ts";

const script = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

test("the compact phone top bar and input stay visible without a floating button", async (t) => {
  const world = setUp();
  const html = await (await world.app.request("/", { headers: { accept: "text/html" } })).text();
  const dom = new JSDOM(html, { url: "https://mac:8443/", runScripts: "outside-only" });
  const { window } = dom;
  t.after(() => window.close());
  Object.assign(window, {
    fetch: (path: string, init?: RequestInit) => world.app.request(path, init),
    EventSource: class { addEventListener() {} },
  });
  window.sessionStorage.setItem("axr-frame-open", "false");
  window.eval(script);
  const { document } = window;
  const bar = document.querySelector<HTMLElement>("#axr-bar");
  const foot = document.querySelector<HTMLElement>("#axr-foot");
  assert.ok(bar && foot);
  assert.equal(document.querySelector("#axr-frame"), null);
  assert.equal(bar.hidden, false);
  assert.equal(foot.hidden, false);
  assert.ok(bar.contains(document.querySelector("#axr-talk")));
  assert.ok(bar.contains(document.querySelector("#axr-fullscreen")));
  assert.ok(foot.querySelector("#axr-message textarea"));
  for (const name of ["tasks", "activity", "home"]) {
    document.querySelector<HTMLButtonElement>(`[data-tab="${name}"]`)!.click();
    assert.equal(document.querySelector<HTMLElement>(`[data-view="${name}"]`)!.hidden, false);
    assert.equal(bar.hidden, false);
    assert.equal(foot.hidden, false);
  }
});

test("the approved manifest and icons are available before LAN sign-in", async () => {
  const { app } = setUp(() => ({ allow: false, signIn: true, reason: "key" }));
  const response = await app.request("/manifest.webmanifest");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-security-policy") ?? "", /manifest-src 'self'/);
  const manifest = await response.json() as { display: string; display_override: string[]; icons: { src: string; sizes: string }[] };
  assert.equal(manifest.display, "standalone");
  assert.deepEqual(manifest.display_override, ["fullscreen", "standalone"]);
  assert.deepEqual(manifest.icons.map((icon) => icon.sizes), ["180x180", "192x192", "512x512"]);
  for (const icon of manifest.icons) {
    const image = await app.request(icon.src);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("content-type"), "image/png");
  }
});

test("the approved live progress log carries server-rendered reply HTML in the talk event", async (t) => {
  const { app, write } = setUp();
  const events = await listen(app, (stop) => t.after(stop));
  await events.until("work");
  const state = sampleState();
  write({ ...state, revision: 1, events: [{ type: "firstmate_reply" }], busy: false, lastTurn: { ...state.lastTurn, reply: { text: "Newest cards now come first." } } });
  await events.until("talk");
  assert.match(events.heard(), /data-talk-reply="Newest cards now come first\."/);
  assert.match(events.heard(), /class="icon mark"/);
});

test("the approved htmx fence strips requests supplied by a card", async () => {
  const { app, write } = setUp();
  const state = sampleState();
  state.cards[0]!.body = '<button data-hx-post="/say" data-hx-trigger="load" hx-get="/say">Read</button>';
  write(state);
  const html = await (await app.request("/cards/card-1-route/fragment")).text();
  const dom = new JSDOM(html);
  const body = dom.window.document.querySelector("form.body")!;
  assert.equal(body.hasAttribute("hx-ignore"), true);
  const button = body.querySelector("button")!;
  assert.equal(button.hasAttribute("data-hx-post"), false);
  assert.equal(button.hasAttribute("data-hx-trigger"), false);
  assert.equal(button.hasAttribute("hx-get"), false);
  dom.window.close();
});
