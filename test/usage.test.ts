import assert from "node:assert/strict";
import { test } from "node:test";
import { setUp } from "./support/app.ts";

// User ask: "How does our usage and gpt credits look like? I think I want that shown in the web app"
test("the usage fragment shows allowance left, resets and Codex credits, and no sign-in email", async () => {
  const { app } = setUp();
  const html = await (await app.request("/fragments/usage")).text();
  assert.match(html, /Claude · Account 1 · Max/);
  assert.match(html, /62% left/);
  assert.match(html, /Resets in 2h 10m/);
  assert.match(html, /Codex · Pro/);
  assert.match(html, /Credits: 15\.00 left/);
  assert.match(html, /Could not be read this time/);
  assert.doesNotMatch(html, /example\.test/);
});
