/** The approved plan's cleaner: keep words, drawings and questions; drop what runs or reaches outside. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { cleanBody } from "../src/clean.ts";
import { isFramed } from "../src/frame.ts";

const plan = readFileSync(new URL("fixtures/plan-card.html", import.meta.url), "utf8");

test("a real plan card keeps its drawing, table, details and questions", () => {
  const clean = cleanBody(plan);
  for (const kept of [
    'viewBox="0 0 750 100"',
    "fill:var(--accent-dim);stroke:var(--accent)",
    'name="route"',
    // A question named like a document property must not be stripped.
    'name="body"',
    "data-inf-recommended",
    "data-inf-write-in",
    "data-inf-tradeoff",
    "<details>",
    'checked=""',
  ])
    assert.ok(clean.includes(kept), kept);
});

test("a body cannot run code, load from elsewhere or pose as the page's controls", () => {
  const clean = cleanBody(`
    <script>steal()</script><style>*{display:none}</style>
    <img src=x onerror="steal()"><img src="https://evil.example/p.png">
    <iframe src="https://evil.example"></iframe><form action="https://evil.example"><input name="q"></form>
    <a href="javascript:steal()">a</a><a href="http://evil.example">b</a>
    <div style="background:url(https://evil.example/x)">c</div>
    <svg><a xlink:href="javascript:steal()"><text>d</text></a><use href="https://evil.example/#s"/>
      <rect fill="url(https://evil.example/f)"/><foreignObject><div onclick="steal()">e</div></foreignObject></svg>
    <input type="hidden" name="h"><input type="submit" formaction="https://evil.example">
    <button id="axr-close" data-axr-act="merge">f</button>
    <meta http-equiv="refresh" content="0;url=https://evil.example">`);
  assert.doesNotMatch(clean, /steal|evil\.example|<script|<style|<iframe|<form|<meta|javascript:|axr-|type="(hidden|submit)"/i);
});

// User request: the Learn HAM store link must open from a card on the phone page.
test("a card's HTTPS link opens a separate browsing context without a referrer", () => {
  const store = "https://play.google.com/store/search?q=Hype%20Apps%20Learn%20HAM&c=apps";
  const clean = cleanBody(`<a href="${store}" target="_self" rel="opener" download ping="https://example.com">Learn HAM</a>`);
  const { window } = new JSDOM(clean);
  try {
    const anchor = window.document.querySelector("a")!;
    assert.equal(anchor.href, store);
    assert.equal(anchor.target, "_blank");
    assert.equal(anchor.rel, "noopener noreferrer");
    assert.equal(anchor.hasAttribute("ping"), false);
    assert.equal(anchor.hasAttribute("download"), false);
  } finally { window.close(); }
});

test("a card picture is served by the app itself", () => {
  const clean = cleanBody(`<img src="app-frame://images/28f42758-0123456789abcdef0123456789abcdef.png" alt="shot">`);
  assert.match(clean, /src="\/pictures\/28f42758-0123456789abcdef0123456789abcdef\.png"/);
});

// User request: "just implement it so it works on the phone as well". A body with a script, a canvas or its own style sheet runs whole in a sealed frame;
// a drawing's own <style> is moved onto its shapes instead (below), so it alone keeps the cleaned page.
test("a body with a script, a canvas or a style sheet outside its drawings runs in a frame", () => {
  assert.equal(isFramed("<canvas></canvas>"), true);
  assert.equal(isFramed("<figure><svg></svg><script>1</script></figure>"), true);
  assert.equal(isFramed("<figure><style>figure{margin:0}</style><p>a</p></figure>"), true);
  assert.equal(isFramed("<svg><style>text{fill:red}</style><text>a</text></svg>"), false);
  assert.equal(isFramed(plan), false);
});

// User report: "The diagrams are not visible". The Mac applies a drawing's own <style>; the page may not keep one.
test("a drawing's style rules move onto its shapes, in the order a browser would apply them", () => {
  const clean = cleanBody(`<p class="t">prose</p>
    <svg><defs><style>
      /* labels */
      text.t, .u { fill: var(--fg-1) }
      text { fill: var(--fg-3); font: 600 12px var(--font-mono) }
      .own { fill: red }
      .t { background: url(https://evil.example/x) }
      @media print { .t { fill: black } }
    </style></defs><text class="t">a</text><text class="own" style="fill: blue">b</text></svg>
    <svg><rect class="u"/></svg>`);
  const { window } = new JSDOM(clean);
  try {
    const style = (selector: string) => window.document.querySelector(selector)!.getAttribute("style");
    // The later declaration wins: a class beats a tag, and a shape's own style beats both.
    assert.equal(style("text.t"), "fill: var(--fg-3); font: 600 12px var(--font-mono);fill: var(--fg-1)");
    assert.equal(style("text.own"), "fill: var(--fg-3); font: 600 12px var(--font-mono);fill: red;fill: blue");
    assert.equal(style("rect"), "fill: var(--fg-1)");
    assert.equal(style("p"), null);
    assert.equal(window.document.querySelector("style"), null);
  } finally { window.close(); }
});

// User request: "just implement it so it works on the phone as well" — a demo in a body without code plays on the page.
test("a demo or sound figure gets a native player that reads the card's own recording", () => {
  const clean = cleanBody(`<figure data-inf-demo="app-frame://media/demo-0123456789abcdef0123456789abcdef.mp4">
      <img src="app-frame://images/demo-0123456789abcdef0123456789abcdef.png" alt="Pressing Send shows the reply"><figcaption>Send</figcaption></figure>
    <figure data-inf-demo="app-frame://media/loud-0123456789abcdef0123456789abcdef.mp4" data-inf-demo-sound="true"></figure>
    <figure data-inf-sound="app-frame://media/voice-0123456789abcdef0123456789abcdef.m4a"><figcaption>Voice</figcaption></figure>
    <figure data-inf-demo="https://evil.example/x.mp4"><img src="app-frame://images/a-0123456789abcdef0123456789abcdef.png" alt=""></figure>`, "card-7");
  const { window } = new JSDOM(clean);
  try {
    const [quiet, loud] = [...window.document.querySelectorAll("video")];
    assert.equal(quiet!.getAttribute("src"), "/cards/card-7/media/demo-0123456789abcdef0123456789abcdef.mp4");
    assert.equal(quiet!.getAttribute("poster"), "/pictures/demo-0123456789abcdef0123456789abcdef.png");
    assert.equal(quiet!.getAttribute("aria-label"), "Pressing Send shows the reply");
    assert.ok(quiet!.hasAttribute("muted") && quiet!.hasAttribute("controls") && quiet!.hasAttribute("playsinline"));
    assert.equal(loud!.hasAttribute("muted"), false);
    assert.equal(window.document.querySelector("audio")!.getAttribute("src"), "/cards/card-7/media/voice-0123456789abcdef0123456789abcdef.m4a");
    // Only a recording Infinitary minted for the card plays; another address keeps its poster.
    assert.equal(window.document.querySelectorAll("video").length, 2);
    assert.equal(window.document.querySelectorAll("figure > img").length, 1);
  } finally { window.close(); }
});
