/** The approved plan's cleaner: keep words, drawings and questions; drop what runs or reaches outside. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { cleanBody, isLivePreview } from "../src/clean.ts";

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

test("a body with its own canvas or script outside a figure is a live preview", () => {
  assert.equal(isLivePreview("<canvas></canvas>"), true);
  assert.equal(isLivePreview("<figure><svg></svg><script>1</script></figure>"), false);
  assert.equal(isLivePreview(plan), false);
});
