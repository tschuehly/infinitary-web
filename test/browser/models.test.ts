import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { chromium } from "playwright";
import { sampleState } from "../sample.ts";
import { setUp } from "../support/app.ts";
import { more } from "../support/phone.ts";

// User request: show the model in the web app. A card's author and the task's current crewmate can differ.
test("the deck names each author's model and the open task follows a model switch", { timeout: 30000 }, async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-phone-models-"));
  const { app, write } = setUp(undefined, folder.path);
  const sample = sampleState();
  const [plan, note] = sample.cards;
  const state = {
    ...sample,
    cards: [
      { ...plan, model: "GPT-6.3 Astra" },
      { ...note, taskId: undefined, author: "firstmate", meta: "firstmate", model: "GPT-6 Sol" },
    ],
    tasks: [{ ...sample.tasks[0], status: "active", lane: "working", activity: "Working", outcome: undefined }],
    board: { ...sample.board, tasks: [{ id: "task-10", key: "DEMO-10", model: "anthropic-claude/claude-fable-5-1" }] },
    details: { "task-10": { id: "task-10", key: "DEMO-10", modelLabel: "Claude Fable 5.1", cards: [], events: [] } },
    slots: { models: [
      { provider: "anthropic-claude", id: "claude-fable-5-1", label: "Claude Fable 5.1" },
      { provider: "openai-codex", id: "gpt-6-sol", label: "GPT-6 Sol" },
    ], byName: [] },
  };
  write(state);
  await using server = createServer(getRequestListener(app.fetch));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 695 }, isMobile: true, hasTouch: true });
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    const head = page.locator("#axr-stage .head");
    assert.match(await head.innerText(), /GPT-6\.3 Astra/);
    assert.ok(await head.getByText("GPT-6.3 Astra").evaluate((name) => {
      const box = name.getBoundingClientRect();
      return box.width > 0 && box.left >= 0 && box.right <= innerWidth && name.scrollWidth <= name.clientWidth;
    }), "the phone shows the full model name");
    await page.locator("#axr-list-switch").tap();
    const list = page.locator("#axr-list");
    assert.match(await list.locator('[data-row="card-1-route"]').innerText(), /GPT-6\.3 Astra/);
    const mate = list.locator('[data-row-open="card-2-note"]');
    assert.match(await mate.innerText(), /GPT-6 Sol/);
    await mate.tap();
    await page.locator('[data-axr-id="card-2-note"]').waitFor();
    assert.match(await head.innerText(), /GPT-6 Sol/);
    await more(page);
    await page.locator('[data-tab="tasks"]').tap();
    const task = page.locator('[data-task="DEMO-10"]');
    await task.tap();
    const record = page.locator("#axr-record .record");
    assert.match(await record.innerText(), /Claude Fable 5\.1/);
    state.board.tasks[0]!.model = "openai-codex/gpt-6-sol";
    state.details["task-10"].modelLabel = "GPT-6 Sol";
    write({ ...state, revision: 1, channels: ["inf:tasks:delta"] });
    await record.getByText("GPT-6 Sol").waitFor({ timeout: 8000 });
    assert.match(await task.innerText(), /GPT-6 Sol/);
    assert.doesNotMatch(await record.innerText(), /Claude Fable/);
  } finally {
    await browser.close();
    server.closeAllConnections();
  }
});
