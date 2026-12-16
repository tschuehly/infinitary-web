import { createHash } from "node:crypto";
import { extname } from "node:path";
import { type Axi, type Card, type CardFile, isId } from "./axi.ts";
import { type ReportFile, reportBytes, reportFiles } from "./report-files.ts";

type Attachment = { kind: "file"; card: string; id: string; name: string; bytes: number; digest: string };
type Image = { kind: "image"; picture: string; name: string; digest?: string };
export type Download = Attachment | Image | ReportFile;

/** A lookup key, not permission: each tap must still match the current card or task. */
export const downloadId = (item: Download) => createHash("sha256").update(JSON.stringify(item)).digest("base64url");

function attachments(task: string, card: string, files: CardFile[] = []): Attachment[] {
  return files.flatMap(({ id, name, bytes, sha256 }) => {
    if (!isId(card) || !/^[a-f0-9]{64}$/.test(sha256) || id !== `${task}-${sha256.slice(0, 32)}` ||
      !Number.isSafeInteger(bytes) || bytes <= 0 || !name || /[\x00-\x1f\x7f/\\]|^\.+$/.test(name)) return [];
    return [{ kind: "file", card, id, name, bytes, digest: sha256 }];
  });
}

function images(task: string, pictures: { src: string; sha256?: string }[]): Image[] {
  const found = new Map<string, Image>();
  for (const { src, sha256 } of pictures) {
    const match = /^app-frame:\/\/images\/(([\w-]{1,64})-[a-f0-9]{32}\.(png|jpg|webp))$/.exec(src);
    if (!match || match[2] !== task || found.has(src)) continue;
    found.set(src, { kind: "image", picture: match[1]!, name: `image-${found.size + 1}.${match[3]}`, digest: sha256 });
  }
  return [...found.values()];
}

export function cardDownloads(card: Card): Download[] {
  if (!card.taskId || !/^[\w-]{1,64}$/.test(card.taskId)) return [];
  // The host lists verified picture ids on an open card; only the body has the extension.
  const pictures = (card.pictures ?? []).flatMap(({ id, sha256 }) => {
    const src = ["png", "jpg", "webp"].map((ext) => `app-frame://images/${id}.${ext}`).find((url) => card.body.includes(url));
    return src ? [{ src, sha256 }] : [];
  });
  return [...attachments(card.taskId, card.id, card.files), ...images(card.taskId, pictures)];
}

export async function taskDownloads(axi: Axi, key: string, root?: string): Promise<Download[]> {
  const id = (await axi.board()).tasks.find((task) => task.key === key)?.id;
  if (!id || !/^[\w-]{1,64}$/.test(id)) return [];
  const detail = await axi.taskDetail(id);
  if (detail.id !== id || detail.key !== key) return [];
  const files = detail.cards.flatMap((card) => attachments(id, card.id, card.files));
  const pictures = images(id, detail.cards.flatMap((card) => card.pictures ?? []));
  const reports = root ? await reportFiles(root, detail) : [];
  // Newest card first. A report can hand on the very PDF its card already offers.
  const seen = new Set<string>();
  return [...files, ...pictures, ...reports].filter((item) => {
    if (!item.digest) return true;
    const key = item.digest.slice(0, 16) + ":" + item.name;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function* cardBytes(axi: Axi, file: Attachment, signal: AbortSignal) {
  for (let offset = 0; offset < file.bytes;) {
    const part = await axi.filePiece(file.card, file.id, offset, signal);
    if (part.offset !== offset || part.name !== file.name || part.bytes !== file.bytes || part.sha256 !== file.digest)
      throw new Error("File changed");
    const bytes = Buffer.from(part.data, "base64");
    if (!bytes.length || bytes.length > Math.min(1024 * 1024, file.bytes - offset)) throw new Error("Invalid file piece");
    offset += bytes.length;
    yield bytes;
  }
}

const types = new Map([[".pdf", "application/pdf"], [".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"], [".webp", "image/webp"]]);

function disposition(name: string) {
  const ascii = name.replace(/[^\w. -]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Withhold the final chunk until the length and digest match. A failed transfer must not look complete. */
async function* checked(source: AsyncIterable<Buffer>, size: number, digest?: string) {
  const hash = createHash("sha256");
  let received = 0;
  for await (const bytes of source) {
    received += bytes.length;
    hash.update(bytes);
    if (received > size || (received === size && digest && !hash.digest("hex").startsWith(digest))) throw new Error("File changed");
    yield bytes;
  }
  if (received !== size) throw new Error("Incomplete file");
}

export async function download(axi: Axi, item: Download, signal: AbortSignal) {
  const type = types.get(extname(item.name).toLowerCase()) ?? "application/octet-stream";
  const headers = new Headers({ "Content-Disposition": disposition(item.name), "Content-Type": type });
  if (item.kind === "image") {
    const picture = await axi.picture(item.picture);
    const bytes = Buffer.from(picture.data, "base64");
    if (picture.contentType !== type || (item.digest && createHash("sha256").update(bytes).digest("hex") !== item.digest))
      throw new Error("Picture changed");
    headers.set("Content-Length", String(bytes.length));
    return { body: bytes, headers };
  }
  const source = item.kind === "file" ? cardBytes(axi, item, signal) : reportBytes(item);
  const chunks = checked(source, item.bytes, item.digest);
  // Find a missing copy before committing an attachment response, including in the phone browser.
  const first = await chunks.next();
  if (first.done) throw new Error("Missing file");
  headers.set("Content-Length", String(item.bytes));
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(first.value); },
    async pull(controller) {
      try {
        const next = await chunks.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      } catch {
        // A stream error can reach server logs; never propagate file paths or command output.
        controller.error(new Error("Download interrupted"));
      }
    },
    async cancel() { await chunks.return(); },
  });
  return { body, headers };
}
