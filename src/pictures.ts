/**
 * Photos a page sends: the iPhone app's limits (`PhoneLimits.images`) and the
 * contract's size for one (`inf:converse`, 7,500,000 base64 characters).
 */
import type { Picture } from "./axi.ts";

export const MAX_PICTURES = 4;
export const MAX_PICTURE_CHARS = 7_500_000;

/** The type is read from the bytes; what the browser called the file proves nothing. */
function typeOf(bytes: Buffer): string | undefined {
  const starts = (hex: string) => bytes.subarray(0, hex.length / 2).toString("hex") === hex;
  if (starts("89504e470d0a1a0a")) return "image/png";
  if (starts("ffd8ff")) return "image/jpeg";
  if (starts("474946383761") || starts("474946383961")) return "image/gif";
  if (starts("52494646") && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return undefined;
}

/** The pictures of a request's base64 strings, or undefined when any of them may not go. */
export function pictures(given: unknown): Picture[] | undefined {
  if (given === undefined) return [];
  if (!Array.isArray(given) || given.length > MAX_PICTURES) return undefined;
  const out: Picture[] = [];
  for (const data of given) {
    if (typeof data !== "string" || !data || data.length > MAX_PICTURE_CHARS || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))
      return undefined;
    const mimeType = typeOf(Buffer.from(data.slice(0, 16), "base64"));
    if (!mimeType) return undefined;
    out.push({ mimeType, data });
  }
  return out;
}
