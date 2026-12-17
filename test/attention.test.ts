import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sampleState } from "./sample.ts";
import { listen, setUp } from "./support/app.ts";

// Shared unread choice: only the released update of this opening can be marked on the Mac.
test("a sighting is scoped to the released card, lifecycle and exact update", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-seen-"));
  const { write, post, inputs } = setUp(undefined, folder.path);
  const state = sampleState();
  const route = { ...state.cards[0]!, currentUpdateId: "route-revised", currentUpdateSeen: false };
  const sight = (version = "offer-1/life-1", updateId = "route-revised") => post(`/cards/${route.id}/seen`, { version, updateId });
  for (const hidden of [{ awaiting: "answer" }, { status: "streaming" }, { minimized: true }]) {
    write({ ...state, cards: [{ ...route, ...hidden }] });
    assert.equal((await sight()).status, 409);
  }
  write({ ...state, cards: [route] });
  assert.equal((await sight("offer-1/life-2")).status, 409);
  assert.equal((await sight("offer-1/life-1", "route-opened")).status, 409);
  assert.deepEqual(inputs(), []);
  assert.equal((await sight()).status, 200);
  assert.equal((await sight()).status, 200);
  assert.deepEqual(inputs().map(({ channel, values }) => [channel, values]), [["inf:cards:seen-update", [route.id, "life-1", "route-revised"]]]);
});

// Live thread: the browser chooses a card, never a task. Only its running answerer can supply words.
test("a live read checks release, version, activity and answerer before reading a task", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-words-"));
  const { app, write, sent } = setUp(undefined, folder.path);
  const state = sampleState();
  const route = state.cards[0]!;
  const active = { ...state, board: { ...state.board, tasks: [{ ...state.board.tasks[0], activity: "running" }] },
    live: { "task-10": { taskId: "task-10", text: "Comparing the routes.", since: route.createdAt } },
    details: { "task-10": { events: [], plan: { items: [{ label: "Check the tailnet", state: "current" }] } } },
  };
  const read = async (version = "offer-1/life-1") => (await app.request(`/cards/${route.id}/live?version=${version}&step=1&taskId=task-11`)).json();
  write(state);
  assert.equal(await read(), null);
  for (const invalid of [{ awaiting: "answer" }, { minimized: true }, { author: "firstmate" }, { replies: false }]) {
    write({ ...active, cards: [{ ...route, ...invalid }] });
    assert.equal(await read(), null);
  }
  write(active);
  assert.equal(await read("offer-1/life-2"), null);
  assert.ok(!sent().some((args) => args[1] === "inf:tasks:crewmate:live"));
  assert.deepEqual(await read(), { taskId: "task-10", text: "Comparing the routes.", step: "Check the tailnet" });
});

// Live words come only from the scoped read. The watch contains other tasks and private text.
test("watch bursts carry one word signal per task, a step and an emote, never the source text", async (t) => {
  const folder = mkdtempDisposableSync(join(tmpdir(), "web-burst-"));
  const { app, write } = setUp(undefined, folder.path);
  const stream = await listen(app, (stop) => t.after(async () => { await stop(); folder[Symbol.dispose](); }));
  await stream.until("sync");
  const delta = { type: "assistant_delta", taskId: "task-10", text: "private working words".repeat(15) };
  write({ ...sampleState(), revision: 1, events: [delta, delta, { ...delta, type: "thinking_delta" },
    { type: "tool_start", taskId: "task-10", callId: "compare", toolName: "bash" },
    { type: "firstmate_emote", emote: "salute", text: "On it" }] });
  await stream.until("emote");
  const signals = stream.heard().split("\n").filter((line) => line.startsWith("data: {")).map((line) => JSON.parse(line.slice(6)));
  assert.deepEqual(signals, [
    { event: "live", type: "assistant_delta", taskId: "task-10" },
    { event: "live", type: "tool_start", taskId: "task-10" },
    { event: "emote", emote: "salute" },
  ]);
});
