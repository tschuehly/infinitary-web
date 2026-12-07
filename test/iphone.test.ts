/**
 * The page copies the look of Infinitary's iPhone app, with a first mate message box.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { sampleState } from "./sample.ts";
import { listen, setUp } from "./support/app.ts";

const ID = "card-1-route";
// A whole one-pixel PNG.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test("every face the stylesheet names is served by the app, and the page may load no other", async () => {
  const { app } = setUp();
  const styles = await app.request("/app.css");
  assert.match(styles.headers.get("content-security-policy") ?? "", /default-src 'none'.*font-src 'self';/);
  const faces = [...(await styles.text()).matchAll(/url\(["']?(\/fonts\/[^"')]+)/g)].map((match) => match[1] as string);
  assert.equal(faces.length, 6);
  for (const face of faces) {
    const answer = await app.request(face);
    assert.equal(answer.headers.get("content-type"), "font/woff2", face);
    assert.equal(Buffer.from(await answer.arrayBuffer()).subarray(0, 4).toString(), "wOF2", face);
  }
  assert.equal((await app.request("/fonts/%2e%2e%2fapp.js")).status, 404);
});

test("a card carries its kind, its task's key and a footer with the default last", async () => {
  const { app } = setUp();
  const plan = await (await app.request(`/cards/${ID}`)).text();
  assert.match(plan, /<span class="chip" data-kind="decision">Decision<\/span>\s*<span class="key">DEMO-10<\/span>/);
  const buttons = [...plan.matchAll(/data-axr-act="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(buttons, ["save-defer", "abandon", "approve"]);
  assert.match(plan, /data-axr-act="approve" data-axr-default/);
  const note = await (await app.request("/cards/card-2-note/fragment")).text();
  assert.match(note, /<span class="chip" data-kind="note">Note<\/span>/);
  assert.deepEqual([...note.matchAll(/class="choice[^>]*>([^<]*)</g)].map((match) => match[1]), ["Got it"]);
});

test("Got it presses a note's own button with the version that was shown", async () => {
  const { post, inputs } = setUp();
  const answer = await post("/cards/card-2-note/done", { version: "offer-2/life-2", text: "thanks" });
  assert.equal(answer.status, 200);
  const [pressed] = inputs();
  const [id, submission, extra] = pressed!.values as [string, Record<string, string>, unknown];
  assert.equal(pressed!.channel, "inf:cards:note-done");
  assert.equal(id, "card-2-note");
  assert.equal(submission.offerId, "offer-2");
  assert.equal(submission.lifecycleId, "life-2");
  assert.deepEqual(extra, { answers: [{ name: "anything_else", values: [], changed: true, written: "thanks" }] });
});

test("the minus puts a card aside and the count brings it back", async () => {
  const { app, post, inputs } = setUp();
  const home = async () =>
    (await (await app.request("/home")).json()) as { cards: { id: string }[]; aside: { id: string }[] };
  await post(`/cards/${ID}/aside`, { aside: true });
  assert.deepEqual(inputs()[0]?.values, [ID, true]);
  assert.deepEqual((await home()).aside.map((card) => card.id), [ID]);
  assert.deepEqual((await home()).cards.map((card) => card.id), ["card-2-note"]);
  await post(`/cards/${ID}/aside`, { aside: false });
  assert.deepEqual((await home()).aside, []);
});

// User request: a list of every card, a row showing its task key and kind, put-aside cards in it.
test("each card in the home list carries its task key and kind, so the list needs no card body", async () => {
  const { app, post } = setUp();
  await post("/cards/card-2-note/aside", { aside: true });
  const home = (await (await app.request("/home")).json()) as Record<string, object[]>;
  assert.deepEqual(home.cards!.map((card) => [(card as any).taskKey, (card as any).kind]), [["DEMO-10", "decision"]]);
  assert.deepEqual(home.aside!.map((card) => [(card as any).taskKey, (card as any).kind]), [["DEMO-11", "note"]]);
});

test("a message in words goes to the first mate through say, naming the shown card", async () => {
  const { post, changes } = setUp();
  assert.equal((await post("/say", { text: "--help me with this", card: ID })).status, 200);
  assert.deepEqual(changes(), [["say", "--card", ID, "--json", "--", "--help me with this"]]);
});

test("a message with photos reaches the first mate from a file only this account can read, then removed", async () => {
  const { post, inputs, sent } = setUp();
  const answer = await post("/say", { text: "What is on this?", images: [PNG], card: ID });
  assert.equal(answer.status, 200);
  const [message] = inputs();
  assert.equal(message!.channel, "inf:converse");
  assert.deepEqual(message!.values, [
    { text: "What is on this?", images: [{ mimeType: "image/png", data: PNG }], visibleCardId: ID },
  ]);
  assert.equal(message!.mode, 0o600);
  assert.equal(existsSync(message!.path), false);
  assert.ok(!sent().flat().some((word) => word.includes(PNG)));
});

test("a card reply with photos sends both to that card", async () => {
  const { post, inputs } = setUp();
  assert.equal((await post(`/cards/${ID}/reply`, { text: "Like this", images: [PNG] })).status, 200);
  assert.equal(inputs()[0]?.channel, "inf:cards:reply");
  assert.deepEqual(inputs()[0]?.values, [ID, { text: "Like this", images: [{ mimeType: "image/png", data: PNG }] }]);
});

test("the last two rounds come oldest first, with whether the first mate is working", async () => {
  const { app } = setUp();
  assert.deepEqual(await (await app.request("/talk")).json(), {
    rounds: [
      { you: "Put new cards first when they arrive.", reply: "Newest cards now come first.", problem: false },
      { you: "Give the page a calmer look", reply: null, problem: false },
    ],
    busy: true,
  });
});

test("Conversation reads thirty rounds at a time, older ones from where the last page ended", async () => {
  const { app, inputs, write } = setUp();
  const rounds = Array.from({ length: 31 }, (_, index) => ({
    ...sampleState().rounds[0]!,
    id: `round-${31 - index}`,
    at: 1796500000000 - index * 60_000,
  }));
  write({ ...sampleState(), rounds });
  const first = (await (await app.request("/conversation")).json()) as { rounds: { id: string; at: number }[]; more: boolean };
  assert.deepEqual([first.rounds.length, first.more], [30, true]);
  const oldest = first.rounds.at(-1)!;
  const second = await (await app.request(`/conversation?at=${oldest.at}&id=${oldest.id}`)).json();
  assert.deepEqual(second, { rounds: [rounds[30]], more: false });
  assert.deepEqual(inputs()[1]?.values, [{ limit: 30, before: { at: oldest.at, id: oldest.id } }]);
});

// User request: "The ordering is different between them" (the conversation's Everything and Cards tabs); newest at the bottom.
test("the Cards tab lists waiting and answered cards oldest first, an answered card with its latest answer", async () => {
  const { app, post, write } = setUp();
  const choice = (id: string, at: number, card: string, label: string) =>
    ({ kind: "choice", id, at, card: { id: card, title: card, presentation: "decision" }, label });
  // As the app answers them, newest first.
  write({ ...sampleState(), rounds: [
    choice("round-3", 1796509500000, "newer-answer", "Approve"),
    choice("round-2", 1796509400000, "older-answer", "Revised"),
    choice("round-1", 1796423000000, "newer-answer", "Not yet"),
  ] });
  // A card put aside still waits, so it takes its place by age.
  await post(`/cards/${ID}/aside`, { aside: true });
  const drawn = await (await app.request("/fragments/conversation?segment=cards")).text();
  assert.deepEqual([...drawn.matchAll(/class="title">([^<]+)</g)].map((one) => one[1]),
    [sampleState().cards[0]!.title, sampleState().cards[1]!.title, "older-answer", "newer-answer"]);
  assert.deepEqual([...drawn.matchAll(/You chose “([^”]+)”/g)].map((one) => one[1]), ["Revised", "Approve"]);
});

test("Activity is read newest first and drawn newest last, and Tasks name their project and open read-only", async () => {
  const { app, changes, sent } = setUp();
  const activity = (await (await app.request("/activity")).json()) as { text: string }[];
  assert.deepEqual(activity.map((line) => line.text), ["Landed: newest cards come first", "Started"]);
  // User request: “make both logs newest item bottom”; the Activity tab draws this fragment.
  const drawn = await (await app.request("/fragments/activity")).text();
  assert.deepEqual([...drawn.matchAll(/<\/span>([^<]+)<\/span><span class="age">/g)].map((line) => line[1]), ["Started", "Landed: newest cards come first"]);
  const tasks = (await (await app.request("/tasks")).json()) as { key: string; lane: string; project: string }[];
  assert.deepEqual(
    tasks.map(({ key, lane, project }) => [key, lane, project]),
    [["DEMO-10", "done", "infinitary-remote"], ["DEMO-13", "working", "infinitary-remote"]],
  );
  const record = (await (await app.request("/tasks/DEMO-10")).json()) as { outcome: string };
  assert.equal(record.outcome, "Approved and built as one part.");
  const before = sent().length;
  assert.equal((await app.request("/tasks/--help")).status, 404);
  assert.equal(sent().length, before);
  assert.deepEqual(changes(), []);
});

test("a first mate answer reaches an open page, and the words streaming toward it do not", async (t) => {
  const { app, write } = setUp();
  const events = await listen(app, (stop) => t.after(stop));
  await events.until("work");
  write({ ...sampleState(), revision: 1, events: [{ type: "assistant_delta", text: "New" }, { type: "firstmate_reply" }] });
  await events.until("talk");
  assert.doesNotMatch(events.heard(), /event: (cards|work)\n/);
});
