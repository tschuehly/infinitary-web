/** Phone delay report: card lookups must start no infinitary-axi process while the watch loop runs. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { sampleState } from "./sample.ts";
import { listen, setUp } from "./support/app.ts";

const reads = (world: ReturnType<typeof setUp>, channel: string) =>
  world.sent().filter((argv) => argv[0] === "api" && argv[1] === channel).length;

test("with a page listening, the card list and board are read once, not per lookup", async (t) => {
  const world = setUp();
  const stream = await listen(world.app, (stop) => t.after(stop));
  await stream.until("cards");
  await world.app.request("/home");
  const lists = reads(world, "inf:cards:list");
  const boards = reads(world, "inf:tasks:board");
  assert.equal(lists, 1);
  for (let lookup = 0; lookup < 3; lookup++) {
    assert.equal((await world.app.request("/home")).status, 200);
    assert.equal((await world.app.request("/cards/card-1-route/fragment")).status, 200);
  }
  assert.equal(reads(world, "inf:cards:list"), lists);
  assert.equal(reads(world, "inf:tasks:board"), boards);
});

test("a change the watch loop reports is read again before the next lookup", async (t) => {
  const world = setUp();
  const stream = await listen(world.app, (stop) => t.after(stop));
  await stream.until("cards");
  assert.equal(((await (await world.app.request("/home")).json()) as { cards: unknown[] }).cards.length, 2);
  const state = sampleState();
  world.write({ ...state, cards: [state.cards[1]], revision: 1 });
  await stream.until("cards");
  assert.deepEqual(((await (await world.app.request("/home")).json()) as { cards: { id: string }[] }).cards.map((card) => card.id), ["card-2-note"]);
});

test("a press forgets the card list, so the next lookup shows what it changed", async (t) => {
  const world = setUp();
  const stream = await listen(world.app, (stop) => t.after(stop));
  await stream.until("cards");
  await world.app.request("/home");
  const done = await world.post("/cards/card-1-route/act", { action: "save-defer", version: "offer-1/life-1", answers: [] });
  assert.equal(done.status, 200);
  const ids = ((await (await world.app.request("/home")).json()) as { cards: { id: string }[] }).cards.map((card) => card.id);
  assert.deepEqual(ids, ["card-2-note"]);
});

test("with no page listening every lookup asks Infinitary, since nothing would say the list is old", async () => {
  const world = setUp();
  await world.app.request("/home");
  await world.app.request("/home");
  assert.equal(reads(world, "inf:cards:list"), 2);
});
