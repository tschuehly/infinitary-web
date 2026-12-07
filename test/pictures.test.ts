/**
 * The approved plan's photo rule: at most four, PNG, JPEG, GIF or WebP by their
 * own bytes, each within the app's 7,500,000 base64 characters.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { pictures } from "../src/pictures.ts";
import { setUp } from "./support/app.ts";

const base64 = (hex: string) => Buffer.from(hex.replaceAll(" ", ""), "hex").toString("base64");
/** A file's opening bytes, padded to whole base64 groups. */
const PNG = base64("89504e470d0a1a0a 0000000d 49484452 00000001 00");
const JPEG = base64("ffd8ffe0 0010 4a464946 00 0101 00 0048 00480000 00");
const GIF = base64("474946383961 0100 0100 800000 000000");
const WEBP = base64("52494646 24000000 57454250 56503820 18000000 30");
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString("base64");
const WAV = base64("52494646 24000000 57415645 666d7420 10000000 01");

const KINDS: { name: string; data: unknown; type?: string }[] = [
  { name: "png", data: PNG, type: "image/png" },
  { name: "jpeg", data: JPEG, type: "image/jpeg" },
  { name: "gif", data: GIF, type: "image/gif" },
  { name: "webp", data: WEBP, type: "image/webp" },
  { name: "svg", data: SVG },
  { name: "wav, which shares WebP's first four bytes", data: WAV },
  { name: "not base64", data: `${PNG} --input` },
  { name: "one character over the limit", data: PNG + "A".repeat(7_500_001 - PNG.length) },
  { name: "not a string", data: { data: PNG } },
];

test("of every list of up to five pictures, only up to four allowed ones pass, with their own types", () => {
  let lists = 0;
  let wrong: string[] = [];
  const check = (list: typeof KINDS) => {
    lists++;
    const allowed = list.length <= 4 && list.every((one) => one.type);
    const expected = allowed ? list.map((one) => ({ mimeType: one.type, data: one.data })) : undefined;
    const got = pictures(list.map((one) => one.data));
    const same =
      got?.length === expected?.length &&
      (got === undefined || got.every((one, i) => one.mimeType === expected![i]!.mimeType && one.data === expected![i]!.data));
    if (!same) wrong.push(list.map((one) => one.name).join(", "));
    if (list.length < 5) for (const kind of KINDS) check([...list, kind]);
  };
  check([]);
  assert.equal(lists, 66_430);
  assert.deepEqual(wrong.slice(0, 5), []);
});

test("the limit itself is allowed", () => {
  const whole = PNG + "A".repeat(7_500_000 - PNG.length);
  assert.equal(pictures([whole])?.length, 1);
});

test("a refused photo sends nothing to Infinitary", async () => {
  const { post, changes } = setUp();
  for (const path of ["/say", "/cards/card-1-route/reply"]) {
    const answer = await post(path, { text: "see this", images: [PNG, SVG] });
    assert.equal(answer.status, 400, path);
  }
  assert.deepEqual(changes(), []);
});
