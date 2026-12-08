/**
 * Photos a page sends: the iPhone app's limits (`PhoneLimits.images`) and the
 * contract's size for one (`inf:converse`, 7,500,000 base64 characters).
 */
import "../public/lanes.js";
import type { Picture } from "./axi.ts";

const { limits } = globalThis.axrLanes;

/** The pictures of a request's base64 strings, or undefined when any of them may not go. */
export function pictures(given: unknown): Picture[] | undefined {
  if (given === undefined) return [];
  if (!Array.isArray(given) || given.length > limits.pictures) return undefined;
  const out: Picture[] = [];
  for (const data of given) {
    if (typeof data !== "string" || !data || data.length > limits.pictureChars || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))
      return undefined;
    // The type is read from the bytes; what the browser called the file proves nothing.
    const mimeType = globalThis.axrLanes.pictureType(Buffer.from(data.slice(0, 16), "base64"));
    if (!mimeType) return undefined;
    out.push({ mimeType, data });
  }
  return out;
}
