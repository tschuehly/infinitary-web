import assert from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempDisposableSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { setUp } from "./support/app.ts";
import { digest, downloadState, pdf, pdfPath, png } from "./support/downloads.ts";

// Requested web downloads must stay behind sign-in and only serve what the card or report names.
async function links(response: Response) {
  assert.equal(response.status, 200);
  return [...JSDOM.fragment(await response.text()).querySelectorAll<HTMLAnchorElement>("a[download]")];
}

test("only a signed-in device can fetch a listed file, and a revised card invalidates the old link", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-download-"));
  let signedIn = true;
  const { app, write, sent } = setUp(() => signedIn ? { allow: true, via: "lan" } : { allow: false, signIn: true, reason: "not signed in" }, folder.path);
  const state = downloadState();
  write(state);
  const html = await (await app.request("/")).text();
  assert.ok(!html.includes("/private/crewmates/"));
  const [file] = await links(new Response(html));
  assert.ok(file);
  const url = file.getAttribute("href")!;
  assert.ok(!url.includes(".pdf"));
  assert.ok(!sent().some((args) => args.includes("inf:cards:file")));
  signedIn = false;
  const before = sent().length;
  assert.equal((await app.request(url)).status, 401);
  assert.equal(sent().length, before);
  signedIn = true;
  const answer = await app.request(url);
  assert.equal(answer.headers.get("content-type"), "application/pdf");
  assert.equal(answer.headers.get("content-length"), String(pdf.length));
  assert.match(answer.headers.get("content-disposition")!, /^attachment; .*filename\*=UTF-8''R%C3%A9sum%C3%A9%202026.pdf$/);
  assert.equal(answer.headers.get("cache-control"), "no-store");
  assert.equal(answer.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await answer.arrayBuffer()), pdf);
  const base = url.slice(0, url.lastIndexOf("/") + 1);
  for (const suffix of ["", "..%2FSecrets%2Fkey", "other.pdf", digest(png)])
    assert.equal((await app.request(base + suffix)).status, 404);
  state.cards[0]!.files = [];
  write(state);
  assert.equal((await app.request(url)).status, 404);
});

test("a missing or changed copy cannot be downloaded in place of the named card file", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-changed-"));
  const { app, write } = setUp(undefined, folder.path);
  const state = downloadState();
  write(state);
  const [file] = await links(await app.request("/"));
  assert.ok(file);
  const url = file.getAttribute("href")!;
  const copy = join(folder.path, "different.pdf");
  const changed = Buffer.from(pdf);
  changed[0] = 0;
  writeFileSync(copy, changed);
  for (const paths of [{}, { [state.cards[0]!.files[0]!.id]: copy }]) {
    write({ ...state, filePaths: paths });
    const response = await app.request(url);
    assert.equal(response.status, 404);
    assert.ok(!response.headers.has("content-disposition"));
    assert.ok(!(await response.text()).includes(folder.path));
  }
});

test("a task offers past card files, named evidence and report copies, never a folder, a link or other tasks' files", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-report-"));
  const { app, write } = setUp(undefined, folder.path);
  const state = downloadState();
  const task = state.details["task-10"];
  state.cards = [];
  task.cards[0]!.state = "closed";
  const root = join(folder.path, task.id);
  const evidence = join(root, "evidence");
  const handover = join(root, "handover-out");
  const proof = join(root, "cards");
  for (const dir of [evidence, handover, proof]) mkdirSync(dir, { recursive: true });
  const notes = readFileSync(new URL("fixtures/notes.md", import.meta.url));
  const kept = `${digest(notes).slice(0, 16)}-notes.md`;
  const log = `${task.id}-${digest(notes)}.txt`;
  writeFileSync(join(proof, log), notes);
  writeFileSync(join(handover, kept), notes);
  for (const name of ["report.pdf", "private.pdf", "other.pdf"]) writeFileSync(join(evidence, name), pdf);
  mkdirSync(join(evidence, "archive.zip"));
  symlinkSync(pdfPath, join(evidence, "shortcut.pdf"));
  linkSync(join(evidence, "private.pdf"), join(evidence, "alias.pdf"));
  task.events.push({ actor: "crewmate", kind: "report", text: `Evidence: evidence/report.pdf, evidence/shortcut.pdf, evidence/alias.pdf, evidence/archive.zip.\n/other/task/evidence/other.pdf evidence/../Secrets/key.txt\n\nFiles handed on, kept for steer_crewmate files_from DEMO-10: ${kept} (${notes.length} B).` },
    { actor: "crewmate", kind: "note", text: "evidence/other.pdf" });
  const detail = { ...task, liveValidation: { rows: [{ evidence: [{ id: "checks", file: log, bytes: notes.length, digest: digest(notes) }] }] } };
  write({ ...state, details: { [task.id]: detail } });
  const offered = await links(await app.request("/fragments/tasks/DEMO-10"));
  assert.equal(offered.length, 5);
  for (const [name, expected] of [["Résumé 2026.pdf", pdf], ["report.pdf", pdf], ["notes.md", notes], ["checks.txt", notes]] as const) {
    const link = offered.find((one) => one.download === name);
    assert.ok(link, name);
    const url = link.getAttribute("href")!;
    assert.ok(!url.includes(name));
    assert.deepEqual(Buffer.from(await (await app.request(url)).arrayBuffer()), expected);
  }
  const report = offered.find((one) => one.download === "report.pdf")!.getAttribute("href")!;
  task.events.length = 0;
  write(state);
  assert.equal((await app.request(report)).status, 404);
});

// The slideshow report names its checks as a list and hands on the same PDF its card already carries.
test("a report's named evidence list adds files but not another copy of the card PDF", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-slides-"));
  const { app, write } = setUp(undefined, folder.path);
  const state = downloadState();
  const task = state.details["task-10"];
  const root = join(folder.path, task.id);
  const attachment = task.cards[0]!.files[0]!;
  attachment.name = "slides.pdf";
  const kept = `${attachment.sha256.slice(0, 16)}-slides.pdf`;
  mkdirSync(join(root, "handover-out"), { recursive: true });
  writeFileSync(join(root, "handover-out", kept), pdf);
  mkdirSync(join(root, "evidence"));
  for (const name of ["cover.png", "last slide.png", "unlisted.png"]) writeFileSync(join(root, "evidence", name), png);
  task.events.push({ actor: "crewmate", kind: "report", text: `Evidence: cover.png, \`last slide.png\`.\n\nFiles handed on, kept for steer_crewmate files_from DEMO-10: ${kept} (19 KB).` });
  write(state);
  const offered = await links(await app.request("/fragments/tasks/DEMO-10"));
  assert.deepEqual(offered.map((one) => one.download), ["slides.pdf", "image-1.png", "cover.png", "last slide.png"]);
});
