/**
 * The approved plan for "I cant attach files only photo on phone": any file may be
 * attached, and each is sorted by its bytes into the Mac's picture, text or
 * other-file list.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { attached } from "../src/attachments.ts";
import { setUp } from "./support/app.ts";

const ID = "card-1-route";
const read = (path: string) => readFileSync(new URL(path, import.meta.url));
const pdf = read("./fixtures/report.pdf").toString("base64");
const markdown = read("./fixtures/notes.md");
const latin1 = read("./fixtures/notes-latin1.txt").toString("base64");
const png = read("../public/icons/180.png").toString("base64");
const chosen = [
  { name: "report.pdf", data: pdf },
  { name: "notes.md", data: markdown.toString("base64") },
  { name: "old.txt", data: latin1 },
  // Named like a document: the bytes decide.
  { name: "scan.pdf", data: png },
];
const lists = {
  images: [{ mimeType: "image/png", data: png, name: "scan.pdf" }],
  files: [{ name: "notes.md", text: markdown.toString("utf8") }],
  attachedFiles: [
    { name: "report.pdf", data: pdf },
    { name: "old.txt", data: latin1 },
  ],
};

test("a message's files reach the first mate as the Mac's own attachments, from Home and under a card", async () => {
  const { post, inputs } = setUp();
  assert.equal((await post("/say", { text: "", attachments: chosen, card: ID })).status, 200);
  assert.equal((await post(`/cards/${ID}/reply`, { text: "See these", attachments: chosen })).status, 200);
  assert.deepEqual(
    inputs().map(({ channel, values }) => ({ channel, values })),
    [
      { channel: "inf:converse", values: [{ text: "", ...lists, visibleCardId: ID }] },
      { channel: "inf:cards:reply", values: [ID, { text: "See these", ...lists }] },
    ],
  );
});

const file = (bytes: Buffer, name = "a.bin") => ({ name, data: bytes.toString("base64") });
const MIB = 1024 * 1024;

test("one message takes 4 text files and 25 MB of other files together, and nothing of a larger one goes", async () => {
  const text = file(markdown, "notes.md");
  assert.ok(!("refused" in attached(undefined, Array(4).fill(text))));
  assert.deepEqual(attached(undefined, Array(5).fill(text)), { refused: "At most 4 text files." });
  const half = file(Buffer.alloc(12.5 * MIB));
  assert.ok(!("refused" in attached(undefined, [half, half])));
  const { post, changes } = setUp();
  const answer = await post("/say", { text: "", attachments: [half, half, file(Buffer.alloc(1))] });
  assert.equal(answer.status, 400);
  assert.equal(((await answer.json()) as { error: string }).error, "A message takes up to 25 MB of files together.");
  assert.deepEqual(changes(), []);
});

test("text over 5 MB travels as a file, and a long name keeps its extension within 120 characters", () => {
  const long = Buffer.alloc(5 * MIB + 1, "a");
  const sent = attached(undefined, [file(long, `${"x".repeat(200)}\n.log`)]);
  assert.ok(!("refused" in sent));
  assert.deepEqual(sent.files, []);
  assert.equal(sent.attachedFiles[0]?.name, `${"x".repeat(116)}.log`);
});
