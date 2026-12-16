/**
 * User request: "just implement it so it works on the phone as well" — a card body that runs its own
 * code (the Studio review card in fixtures/studio) runs in a sealed frame, its recordings play from the
 * Mac a piece at a time, and its footer press carries what its script staged.
 */
import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { setUp } from "./support/app.ts";
import { fixture, ID, ORIGINAL, POSTER, RATING, STAGED, studioState } from "./support/studio.ts";

function studio(folder: string, ...args: Parameters<typeof studioState>) {
  const setup = setUp(undefined, folder);
  setup.write(studioState(...args));
  return setup;
}

test("a body with a script is drawn as an empty frame holder, and its document is sealed by its own policy", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-frame-"));
  const { app } = studio(folder.path);
  const page = new JSDOM(await (await app.request(`/cards/${ID}`)).text()).window.document;
  const holder = page.querySelector(".body.framed")!;
  assert.equal(holder.getAttribute("data-axr-frame"), `/cards/${ID}/frame?v=offer-9%2Flife-9`);
  assert.equal(holder.querySelector("script, style, iframe, figure"), null, "the page itself carries none of the body");

  const answer = await app.request(`/cards/${ID}/frame?v=offer-9/life-9&theme=light`);
  assert.equal(answer.status, 200);
  const policy = answer.headers.get("content-security-policy")!;
  for (const rule of ["default-src 'none'", "connect-src 'none'", "img-src data: blob:", "frame-ancestors 'self'", "sandbox allow-scripts"])
    assert.ok(policy.split("; ").includes(rule), `the frame's policy has ${rule}: ${policy}`);
  assert.ok(!/allow-same-origin/.test(policy));
  const html = await answer.text();
  const frame = new JSDOM(html).window.document;
  assert.equal(frame.documentElement.dataset.theme, "light");
  const tiles = frame.querySelector("template")!.innerHTML;
  assert.match(tiles, new RegExp(`src="data:image/jpeg;base64,${readFileSync(fixture("tiles.jpg")).toString("base64").slice(0, 40).replace(/[+/]/g, "\\$&")}`));
  assert.match(frame.querySelector(".pq-fallback img")!.getAttribute("src")!, /^data:image\/png;base64,iVBORw0KGgo/);
  assert.match(html, /url\("data:font\/woff2;base64,d09GMg/, "the card's own faces are inlined");
  assert.ok(!html.includes("app-frame://images") && !html.includes("app-frame://typefaces"));
  // The recording stays an address the bridge asks the page for, never inlined.
  assert.equal(frame.querySelector("figure[data-inf-demo]")!.getAttribute("data-inf-demo"), `app-frame://media/${ORIGINAL}`);
});

test("a body without code is cleaned on the page, and has no frame document", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-frame-"));
  const { app } = studio(folder.path);
  assert.equal((await app.request("/cards/card-1-route/frame?v=offer-1/life-1")).status, 404);
  const page = new JSDOM(await (await app.request("/cards/card-1-route")).text()).window.document;
  assert.equal(page.querySelector(".body.framed"), null);
});

test("a framed body's recording is read in pieces of at most 1 MiB, by range, and only by the name the card carries", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-media-"));
  // 2.5 MiB: three pieces when read whole.
  const bytes = Buffer.alloc(2.5 * 1024 * 1024);
  for (let at = 0; at < bytes.length; at += 4) bytes.writeUInt32BE(at, at);
  const path = join(folder.path, "long.mp4");
  writeFileSync(path, bytes);
  const { app, sent } = studio(folder.path, path);
  const url = `/cards/${ID}/media/${ORIGINAL}`;
  const reads = () => sent().filter((argv) => argv[1] === "inf:cards:media").map((argv) => argv.slice(-3).map((one) => JSON.parse(one)));

  const ranged = await app.request(url, { headers: { range: "bytes=1000-" } });
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get("content-type"), "video/mp4");
  assert.equal(ranged.headers.get("content-range"), `bytes 1000-${1000 + 1048576 - 1}/${bytes.length}`);
  assert.deepEqual(Buffer.from(await ranged.arrayBuffer()), bytes.subarray(1000, 1000 + 1048576));
  assert.deepEqual(reads(), [[ORIGINAL, 1000, 1048576]]);

  const tail = await app.request(url, { headers: { range: "bytes=-16" } });
  assert.equal(tail.headers.get("content-range"), `bytes ${bytes.length - 16}-${bytes.length - 1}/${bytes.length}`);
  assert.deepEqual(Buffer.from(await tail.arrayBuffer()), bytes.subarray(-16));

  assert.equal((await app.request(url, { headers: { range: `bytes=${bytes.length}-` } })).status, 416);

  const before = reads().length;
  const whole = await app.request(url);
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get("content-length"), String(bytes.length));
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), bytes);
  assert.deepEqual(reads().slice(before).map(([, offset, length]) => [offset, length]),
    [[0, 1048576], [1048576, 1048576], [2097152, 524288]]);

  // A name of the same shape the card does not carry, and the card's poster, are no recording of it.
  const asked = reads().length;
  for (const other of ["studio-00000000000000000000000000000000.mp4", POSTER, "..%2Fstate.json"])
    assert.equal((await app.request(`/cards/${ID}/media/${other}`)).status, 404, other);
  assert.equal((await app.request(`/cards/card-1-route/media/${ORIGINAL}`)).status, 404);
  assert.equal(reads().length, asked, "nothing is asked of the Mac for a name the card does not carry");
});

test("a recording the Mac answers with another kind than its name is not served", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-media-"));
  const { app } = studio(folder.path, fileURLToPath(fixture("original.mp4")), "image/gif");
  assert.equal((await app.request(`/cards/${ID}/media/${ORIGINAL}`)).status, 404);
  assert.equal((await app.request(`/cards/${ID}/media/${ORIGINAL}`, { headers: { range: "bytes=0-" } })).status, 404);
});

test("a framed card's press sends its answers and staged settings as the window's own choice", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-act-"));
  const { post, inputs, changes } = studio(folder.path);
  const snapshot = JSON.stringify({ rating: 4, comments: [], interactive: true });
  const answer = await post(`/cards/${ID}/act`, {
    action: "approve-video",
    version: "offer-9/life-9",
    answers: [[RATING, "4"], ["anything_else", "Looks right"]],
    staged: [[STAGED, snapshot]],
    reading: "fresh",
  });
  assert.equal(answer.status, 200);
  assert.ok(!changes().some((argv) => argv[0] === "card"), "no `card act`, which refuses a staged setting");
  const [sent] = inputs();
  assert.equal(sent!.channel, "inf:cards:act");
  const [card, action, source, value, submission] = sent!.values as [string, string, string, { answers: unknown[] }, Record<string, string>];
  assert.deepEqual([card, action, source], [ID, "approve-video", "chrome"]);
  assert.deepEqual(value.answers, [
    { name: RATING, values: ["4"], changed: true },
    { name: "anything_else", values: [], changed: true, written: "Looks right" },
    { name: STAGED, values: [snapshot], changed: true, json: true },
  ]);
  assert.equal(submission.offerId, "offer-9");
  assert.equal(submission.lifecycleId, "life-9");
  assert.equal(submission.reading, "fresh");
  assert.match(submission.id!, /^web-[0-9a-f-]{36}$/);
});

test("a framed card's stale press comes back as Infinitary's refusal", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-act-"));
  const { post } = studio(folder.path);
  const answer = await post(`/cards/${ID}/act`, { action: "approve-video", version: "offer-8/life-9", answers: [], staged: [] });
  assert.deepEqual(await answer.json(), { error: "This card changed since you read it.", code: "REFUSED" });
});

test("a staged setting that is not JSON, or answers over 64 KB, are not sent", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-act-"));
  const { post, inputs } = studio(folder.path);
  const bad = await post(`/cards/${ID}/act`, { action: "approve-video", version: "offer-9/life-9", answers: [], staged: [[STAGED, "{not json"]] });
  assert.equal(bad.status, 400);
  const large = await post(`/cards/${ID}/act`, {
    action: "approve-video", version: "offer-9/life-9", answers: [], staged: [[STAGED, JSON.stringify("x".repeat(70 * 1024))]],
  });
  assert.equal((await large.json()).code, "TOO_LARGE");
  assert.deepEqual(inputs(), []);
});
