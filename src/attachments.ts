/** What a page attaches, sorted into the three lists `inf:converse` and `inf:cards:reply` take. */
import "../public/lanes.js";
import type { Picture } from "./axi.ts";
import { pictures } from "./pictures.ts";

const { limits, refusals, lane } = globalThis.axrLanes;

export type Attached = {
  images: Picture[];
  files: { name: string; text: string }[];
  attachedFiles: { name: string; data: string }[];
};

const NAME_CHARS = 120;

/** The contract's name for a file: 1 to 120 characters, no control characters, the extension kept. */
function nameOf(given: string): string {
  const clean = given.replace(/[\x00-\x1f\x7f]/g, "").trim() || "file";
  if (clean.length <= NAME_CHARS) return clean;
  const dot = clean.lastIndexOf(".");
  const extension = dot > 0 && clean.length - dot <= 20 ? clean.slice(dot) : "";
  // A cut must not leave half of a surrogate pair.
  return clean.slice(0, NAME_CHARS - extension.length).replace(/[\ud800-\udbff]$/, "") + extension;
}

/**
 * `images` is what a page loaded before files could be attached still sends.
 * A refusal is the words the person reads, and nothing of that message goes.
 */
export function attached(images: unknown, attachments: unknown): Attached | { refused: string } {
  const photos = pictures(images);
  if (!photos) return { refused: "Send at most 4 photos, PNG, JPEG, GIF or WebP, each under 5.6 MB." };
  const out: Attached = { images: photos, files: [], attachedFiles: [] };
  const unreadable = { refused: "Those attachments could not be read." };
  if (attachments === undefined) return out;
  if (!Array.isArray(attachments)) return unreadable;
  let fileBytes = 0;
  for (const one of attachments) {
    const { name, data } = (one ?? {}) as { name?: unknown; data?: unknown };
    if (typeof name !== "string" || typeof data !== "string") return unreadable;
    // Checked before decoding: no lane takes a longer one.
    if (data.length > Math.ceil(limits.fileBytes / 3) * 4) return { refused: refusals.files };
    if (data.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return unreadable;
    const bytes = Buffer.from(data, "base64");
    const sorted = lane(bytes);
    if (sorted.kind === "picture") {
      if (data.length > limits.pictureChars) return { refused: refusals.pictureSize };
      if (out.images.push({ mimeType: sorted.mimeType, data, name: nameOf(name) }) > limits.pictures)
        return { refused: refusals.pictures };
    } else if (sorted.kind === "text") {
      if (out.files.push({ name: nameOf(name), text: sorted.text }) > limits.texts) return { refused: refusals.texts };
    } else {
      fileBytes += bytes.length;
      if (fileBytes > limits.fileBytes) return { refused: refusals.files };
      out.attachedFiles.push({ name: nameOf(name), data });
    }
  }
  return out;
}
