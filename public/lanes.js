/*
 * Which of the Mac's three lanes a file belongs to, read from its bytes and never
 * from its name or browser type (Infinitary's docs/composer.md, "Files"). The page
 * and the server both load this file, so the page's early refusal matches the server's.
 */
(() => {
  const limits = {
    pictures: 4,
    /** Base64 characters, the contract's size for one picture. */
    pictureChars: 7_500_000,
    texts: 4,
    textBytes: 5 * 1024 * 1024,
    /** All other files of one message together. */
    fileBytes: 25 * 1024 * 1024,
  };
  const refusals = {
    pictures: "At most 4 photos.",
    pictureSize: "A photo takes at most 5.6 MB.",
    texts: "At most 4 text files.",
    files: "A message takes up to 25 MB of files together.",
  };

  function pictureType(bytes) {
    const starts = (...head) => head.every((byte, at) => byte === undefined || bytes[at] === byte);
    if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
    if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
    if (starts(0x47, 0x49, 0x46, 0x38, 0x37, 0x61) || starts(0x47, 0x49, 0x46, 0x38, 0x39, 0x61)) return "image/gif";
    // "RIFF", four bytes of length, "WEBP".
    if (starts(0x52, 0x49, 0x46, 0x46, undefined, undefined, undefined, undefined, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
    return undefined;
  }

  /** Strict UTF-8 with its BOM kept. Control bytes other than tab, line feed, form feed, return and escape mean binary. */
  function textOf(bytes) {
    if (bytes.length > limits.textBytes) return undefined;
    if (bytes.some((byte) => byte < 0x20 && ![0x09, 0x0a, 0x0c, 0x0d, 0x1b].includes(byte))) return undefined;
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      return undefined;
    }
  }

  function lane(bytes) {
    const mimeType = pictureType(bytes);
    if (mimeType) return { kind: "picture", mimeType };
    const text = textOf(bytes);
    return text === undefined ? { kind: "file" } : { kind: "text", text };
  }

  globalThis.axrLanes = { limits, refusals, pictureType, lane };
})();
