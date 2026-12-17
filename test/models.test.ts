import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { sampleState } from "./sample.ts";
import { setUp } from "./support/app.ts";

// User request: show the model in Tasks. The board and the task list can arrive in different orders.
test("task rows use listed and by-name model labels without exposing the catalog or reading every task", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-models-"));
  const { app, write, sent } = setUp(undefined, folder.path);
  const state = sampleState();
  write({
    ...state,
    board: { ...state.board, tasks: [
      { id: "task-13", key: "DEMO-13", model: "openai-codex/gpt-6.3-astra" },
      { id: "task-10", key: "DEMO-10", model: "anthropic-claude/claude-fable-5-1" },
    ] },
    slots: {
      models: [{ provider: "openai-codex", id: "gpt-6.3-astra", label: "GPT-6.3 Astra" }],
      byName: [
        { provider: "anthropic-claude", id: "claude-fable-5-1", label: "Claude Fable 5.1" },
        { provider: "openai-codex", id: "gpt-6-sol", label: "GPT-6 Sol" },
      ],
    },
  });
  const html = await (await app.request("/fragments/tasks")).text();
  const page = JSDOM.fragment(html);
  assert.match(page.querySelector('[data-task="DEMO-13"]')!.textContent, /GPT-6\.3 Astra/);
  assert.match(page.querySelector('[data-task="DEMO-10"]')!.textContent, /Claude Fable 5\.1/);
  assert.doesNotMatch(html, /openai-codex|anthropic-claude|GPT-6 Sol/);
  assert.equal(sent().filter((args) => args[1] === "inf:tasks:detail").length, 0);
});
