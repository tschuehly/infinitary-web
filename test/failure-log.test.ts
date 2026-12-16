// The web refusal investigation called for one private action/reason pair per failure, not per command.
import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/app.ts";
import { axi, AxiFailure, versionOf } from "../src/axi.ts";
import { sampleState } from "./sample.ts";
import { key, setUp } from "./support/app.ts";

const state = sampleState();
const plan = state.cards[0]!;
const note = state.cards[1]!;
const path = `/cards/${plan.id}`;
const press = { action: "approve", version: versionOf(plan), answers: [["anything_else", "Keep the phone layout."]] };

test("refused taps count separately from notes and failed thread reads, never from successful or duplicate sends", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-log-"));
  const { app, post, logged, changes, write } = setUp(undefined, folder.path);
  write({ ...state, cards: [{ ...plan, offerId: "updated" }, { ...note, offerId: "revised" }] });
  for (let tap = 0; tap < 2; tap++) assert.equal((await post(`${path}/act`, press)).status, 502);
  await post(`/cards/${note.id}/done`, { version: versionOf(note), text: "Please send the report." });
  assert.equal((await post(`${path}/reply`, { text: "Keep the first option" })).status, 200);
  write({ ...state, cards: [] });
  await app.request(`${path}/thread`);
  await post(`${path}/reply`, { text: "What about the second option?" });
  await post(`${path}/aside`, { aside: true });
  write(state);
  await post(`${path}/act`, press);
  await post(`${path}/act`, press);
  assert.deepEqual(logged, [
    "failed action=press reason=changed",
    "failed action=press reason=changed",
    "failed action=note reason=changed",
    "failed action=thread-read reason=unavailable",
    "failed action=reply reason=unavailable",
    "failed action=aside reason=unavailable",
  ]);
  assert.deepEqual(changes().map((args) => args[1]), ["act", "act", "inf:cards:note-done", "reply", "act"]);
});

test("failures before delivery count without logging form values, sign-in details, attachment names or paths", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-log-"));
  const { app, post, token, logged, changes } = setUp(undefined, folder.path);
  await app.request("/signin", {
    method: "POST", headers: { host: "mac", origin: "https://mac" },
    body: new URLSearchParams({ token, key: "abcd-efgh-jkmn-pqrt" }),
  });
  await post(`${path}/act`, press, { origin: "https://other.example.test" });
  await post(`${path}/reply`, { text: "More detail please" }, { "x-axr-token": "previous-page" });
  await post(`${path}/act`, { ...press, version: "" });
  await post("/say", { text: "See the build", attachments: [{ name: "build-report.pdf", data: "truncated" }] });
  await post("/say", { text: "See the build" }, { "content-length": "100000000" });
  await post("/admin/requests/0123456789abcdef0123456789abcdef/approve", { digest: "d".repeat(64) });
  await post("/not-a-route/secret?words=private", {});
  assert.deepEqual(logged, [
    "failed action=sign-in reason=sign-in",
    "failed action=press reason=origin",
    "failed action=reply reason=stale-page",
    "failed action=press reason=invalid",
    "failed action=message reason=attachment",
    "failed action=message reason=too-large",
    "failed action=admin reason=read-only",
    "failed action=other reason=not-found",
  ]);
  assert.deepEqual(changes(), []);
});

test("a denied reply and a disconnected message each log one category, not a gate reason or command text", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-log-"));
  let signedIn = false;
  const { post, logged, write } = setUp(() => signedIn
    ? { allow: true, via: "lan" }
    : { allow: false, signIn: true, reason: "this device has not entered the key" }, folder.path);
  await post(`${path}/reply`, { text: "Keep both options" });
  signedIn = true;
  write({ ...state, closed: true });
  await post("/say", { text: "Check the release" });
  assert.deepEqual(logged, ["failed action=reply reason=sign-in", "failed action=message reason=connection"]);
});

test("a disconnected task read counts once even when both the task and its file list fail", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-log-"));
  const { app, logged, write } = setUp(undefined, folder.path);
  write({ ...state, closed: true });
  const response = await app.request(`/fragments/tasks/${state.tasks[0]!.key}`);
  assert.equal(response.status, 502);
  assert.deepEqual(logged, ["failed action=task-read reason=connection"]);
});

test("a command race, an unfamiliar refusal, an untrusted code and an exception name never enter the log verbatim", async () => {
  const logged: string[] = [];
  const failures = [
    new AxiFailure("This choice is not ready. Wait for the card to return.", "REFUSED"),
    new AxiFailure(`No open card ${plan.id}`, "REFUSED"),
    new AxiFailure(`Cannot approve ${plan.title}`, "REFUSED"),
    new AxiFailure(plan.body, `unexpected ${plan.id}\n${plan.title}`),
    Object.assign(new Error(plan.body), { name: plan.title }),
  ];
  const { app, token } = createApp({
    axi: { ...axi("/nonexistent"), cards: async () => [plan], act: async () => { throw failures.shift(); } },
    lanKey: key, gate: async () => ({ allow: true, via: "tailnet" }), log: (line) => logged.push(line),
  });
  for (const reason of ["not-ready", "closed", "refused", "command", "internal"]) {
    const response = await app.request(`${path}/act`, {
      method: "POST", headers: { host: "mac", origin: "https://mac", "x-axr-token": token }, body: JSON.stringify(press),
    });
    assert.equal(response.status, 502);
    assert.deepEqual(logged.splice(0), [`failed action=press reason=${reason}`]);
  }
});
