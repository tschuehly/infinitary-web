// Phone Secrets plan: a current host offer on any signed-in route can save only over the pinned door.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import type { Decision } from "../src/access.ts";
import { listen, setUp } from "./support/app.ts";
import { secretCard, secretUseCard, testDoor } from "./support/secrets.ts";

const card = secretCard();
const path = `/cards/${card.id}/keep`;
const values = ["s1", "s2"].map((field) => ({ field, value: ` ${randomBytes(24).toString("base64")} ` }));
const input = { pass: "pass-keep", values };
const data = { ...input, version: "offer-1/life-1" };
const leaked = (record: unknown) => values.some(({ value }) => JSON.stringify(record).includes(value.trim()));

// Secrets use incident: even simultaneous taps from old pages must not report a successful press or close the request.
test("a Secrets use approval never reaches card act or the framed card API", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-secret-use-"));
  const world = setUp(undefined, folder.path);
  for (const framed of [false, true]) {
    const use = secretUseCard();
    if (framed) use.body += `<style>.secret-request code { white-space: pre-wrap }</style>`;
    world.write({ cards: [use] });
    for (const action of use.actions) {
      if (action.label === "Not now") continue;
      const press = () => world.post(`/cards/${use.id}/act`, { version: `${use.offerId}/${use.lifecycleId}`, action: action.id, answers: [] });
      const results = await Promise.all([press(), press()]);
      assert.deepEqual(results.map((result) => result.status), [409, 409], action.label);
      for (const result of results) assert.match((await result.json() as { error: string }).error, /Touch ID.*Mac|Mac.*Touch ID/);
    }
  }
  assert.deepEqual(world.changes(), []);
});

test("each admitted route sends exactly the offered values once after the pinned protocol-16 hello", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-keep-"));
  await using door = await testDoor(folder.path);
  let decision: Decision = { allow: true, via: "tailnet" };
  const world = setUp(() => decision, folder.path);
  world.write({ cards: [card] });
  for (const via of ["tailnet", "lan", "cloudflare"] as const) {
    decision = { allow: true, via };
    const response = await world.post(path, data);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { kept: true });
    assert.deepEqual(door.upgrades.splice(0), [{ path: "/connection", tls: "TLSv1.3", keyMatches: true, origin: undefined }]);
    // A diff of the invocation would itself print the values on failure.
    assert.equal(isDeepStrictEqual(door.frames.splice(0), [
      { t: "hello", protocolVersion: "16.0.0", changes: ["secrets-ask"] },
      { t: "invoke", id: 1, channel: "inf:secrets:keep", args: [input] },
    ]), true);
  }
  assert.equal(leaked([world.logged, world.sent(), world.inputs()]), false);
  assert.deepEqual(world.changes(), []);
});

// Infinitary's connection protocol (Pacing and liveness): the Mac's welcome now exceeds one piece.
test("a split welcome, push and result confirm one save only at their declared UTF-8 byte lengths", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-parts-"));
  await using door = await testDoor(folder.path);
  const world = setUp(undefined, folder.path);
  world.write({ cards: [card] });
  Object.assign(door.welcome, { name: "Léa’s Mac" });
  door.messages = (frame) => {
    const text = JSON.stringify(frame);
    return [JSON.stringify({ t: "parts", bytes: Buffer.byteLength(text) }), text.slice(0, 16), text.slice(16, 32), text.slice(32)];
  };
  assert.deepEqual(await (await world.post(path, data)).json(), { kept: true });
  assert.deepEqual(door.frames.splice(0).map((frame) => (frame as { t: string }).t), ["hello", "invoke"]);

  const welcome = JSON.stringify(door.welcome);
  door.messages = () => [JSON.stringify({ t: "parts", bytes: welcome.length }), welcome.slice(0, 16), welcome.slice(16)];
  assert.equal((await world.post(path, data)).status, 409);
  assert.equal(door.frames.length, 1, "a welcome longer than declared must not release the values");
});

test("the gate, size limit and fresh host card reject invalid saves before a door upgrade", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-guard-"));
  await using door = await testDoor(folder.path);
  let decision: Decision = { allow: false, reason: "a program on this computer" };
  const world = setUp(() => decision, folder.path);
  world.write({ cards: [card] });
  async function refused(status: number, body: unknown = data, headers?: Record<string, string>) {
    const response = await world.post(path, body, headers);
    assert.equal(response.status, status);
    const result = await response.json() as { kept: boolean; words: string };
    assert.deepEqual(Object.keys(result).sort(), ["kept", "words"]);
    assert.equal(result.kept, false);
    assert.equal(leaked(result), false);
  }
  await refused(403);
  decision = { allow: true, via: "cloudflare" };
  await refused(403, data, { origin: "https://example.org" });
  await refused(403, data, { "x-axr-token": "wrong" });
  await refused(413, { ...data, values: [{ field: "s1", value: "x".repeat(65536) }, values[1]] });
  await refused(400, null);
  await refused(409, { ...data, pass: "pass-dont" });
  await refused(409, { ...data, version: "prior/life-1" });
  await refused(409, { ...data, version: "offer-1/prior" });
  for (const wrong of [[values[0]], [values[0], values[0]], [values[0], { ...values[1], field: "other" }], [values[0], { field: "s2", value: "" }]])
    await refused(409, { ...data, values: wrong });
  assert.equal((await world.post(`/cards/${card.id}/act`, { version: data.version, action: input.pass, answers: [] })).status, 409);
  let cancel!: () => Promise<void>;
  const stream = await listen(world.app, (stop) => { cancel = stop; });
  try {
    await stream.until("cards");
    await world.app.request("/home");
    // Change the offer without a watch event, leaving an apparently valid pass in memory.
    const malformed = secretCard();
    malformed.actions[1].effect.arg = "{";
    const duplicate = secretCard();
    duplicate.actions[1].effect.arg = JSON.stringify({ fields: [{ id: "s1", name: "DHL_API_KEY" }, { id: "s1", name: "DHL_API_SECRET" }] });
    const unlock = secretCard();
    unlock.actions[1].effect.op = "secrets-decision";
    for (const changed of [secretCard("new-pass"), malformed, duplicate, unlock, { ...card, author: "crewmate" },
      { ...card, status: "streaming" }, { ...card, minimized: true }, { ...card, awaiting: "answer" }]) {
      world.write({ cards: [changed] });
      await refused(409);
    }
    world.write({ cards: [] });
    await refused(409);
  } finally {
    await cancel();
  }
  assert.equal(door.upgrades.length, 0);
  assert.equal(leaked([world.logged, world.sent(), world.inputs()]), false);
  assert.deepEqual(world.changes(), []);
});

test("an absent, unpinned, unauthorized or incompatible Mac never receives a keep", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-auth-"));
  const world = setUp(undefined, folder.path);
  world.write({ cards: [card] });
  const save = async () => {
    const result = await (await world.post(path, data)).json() as { kept: boolean; words: string };
    assert.equal(result.kept, false);
    return result.words;
  };
  assert.match(await save(), /closed on the Mac/);
  await using door = await testDoor(folder.path);
  door.write("pin", randomBytes(32).toString("base64url"));
  await save();
  assert.equal(door.upgrades.length, 0, "even the key header must wait for the pin");
  door.write("pin", door.pin);
  const welcome = door.welcome;
  for (const different of [{ protocolVersion: "17.0.0" }, { access: "read" }, { changes: [] }]) {
    door.welcome = { ...welcome, ...different };
    await save();
    assert.equal(door.frames.length, 1);
    assert.equal((door.frames.pop() as { t: string }).t, "hello");
  }
  door.welcome = welcome;
  door.write("key", randomBytes(32).toString("hex"));
  await save();
  assert.equal(door.upgrades.at(-1)?.keyMatches, false);
  assert.equal(door.frames.length, 0);
});

test("lost or malformed answers are not retried, and the response and logs never echo private input", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-result-"));
  await using door = await testDoor(folder.path);
  const world = setUp(undefined, folder.path);
  world.write({ cards: [card] });
  for (const reply of [null, { t: "result", id: 2, ok: true, value: { kept: true } },
    { t: "result", id: 1, ok: false, error: values[0].value },
    { t: "result", id: 1, ok: true, value: { kept: false, words: values[0].value, values } }]) {
    door.reply = () => reply;
    const result = await (await world.post(path, data)).json() as { kept: boolean };
    assert.equal(result.kept, false);
    assert.equal(leaked([result, world.logged, world.sent(), world.inputs()]), false);
    assert.equal(door.upgrades.splice(0).length, 1);
    assert.equal(door.frames.splice(0).length, 2);
  }
});
