import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { extname, join } from "node:path";
import type { TaskDetail } from "./axi.ts";

// The command exposes the report events, not a file browser. Match only a single
// named leaf under one of this task's fixed directories, never a path from HTTP.
type Reference = {
  area: "evidence" | "handover-out" | "cards";
  file: string;
  name: string;
  digest?: string;
  bytes?: number;
};

export type ReportFile = {
  kind: "report";
  name: string;
  path: string;
  bytes: number;
  digest?: string;
  dev: number;
  ino: number;
  modified: number;
};

// Only explicit evidence paths and lists qualify. A filename in ordinary prose,
// an incoming message or another task's absolute path grants nothing.
function* evidenceNames(text: string) {
  for (const match of text.matchAll(/(?:^|[\s(])(?:[`"']evidence\/([^`"'\n]+)[`"']|evidence\/([^\s,;:)]+))/g))
    yield (match[1] ?? match[2]!).replace(/\.$/, "");
  for (const list of text.matchAll(/\bEvidence:[ \t]*([^\n]+)/gi)) {
    for (const entry of list[1]!.split(/,\s*(?:and\s+)?|\s+and\s+/)) {
      const item = entry.trim().replace(/\.$/, "");
      const quoted = /^([`"'])(.+)\1$/.exec(item);
      if (quoted || !item.includes(" ")) yield quoted?.[2] ?? item;
    }
  }
}

function* references(task: TaskDetail, home: string): Generator<Reference> {
  for (const event of task.events) {
    if (event.kind !== "report" || event.actor !== "crewmate") continue;
    const text = event.text.replaceAll(`${home}/evidence/`, "evidence/");
    for (const file of evidenceNames(text)) {
      if (/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*\.[\p{L}\p{N}]+$/u.test(file))
        yield { area: "evidence", file, name: file };
    }
    // Protocol 16 puts the host's verified handover names in a report trailer,
    // not in the task's summary or its incoming message attachments.
    const trailer = `Files handed on, kept for steer_crewmate files_from ${task.key}: `;
    const line = text.split("\n").find((line) => line.startsWith(trailer));
    if (!line) continue;
    for (const item of line.slice(trailer.length).split(", ")) {
      const match = /^(([0-9a-f]{16})-([A-Za-z0-9_-]{1,100}\.[A-Za-z0-9]{1,16})) \(/.exec(item);
      if (match) yield { area: "handover-out", file: match[1]!, digest: match[2], name: match[3]! };
    }
  }
  for (const row of task.liveValidation?.rows ?? []) {
    for (const { id, file, digest, bytes } of row.evidence) {
      if (!file.startsWith(`${task.id}-`) || !/^[a-f0-9]{64}$/.test(digest) || !/^[\w-]+$/.test(id)) continue;
      const suffix = file.slice(task.id.length + 1);
      if (/^(?:[a-f0-9]{32}|[a-f0-9]{64})\.(?:png|jpg|webp|mp4|gif|txt|json|log)$/.test(suffix))
        yield { area: "cards", file, name: id + extname(file), digest, bytes };
    }
  }
}

/** No directory scans, even to find out which of a report's files are still kept. */
export async function reportFiles(root: string, task: TaskDetail): Promise<ReportFile[]> {
  if (!/^[\w-]{1,64}$/.test(task.id)) return [];
  const home = join(root, task.id);
  const out: ReportFile[] = [];
  const seen = new Set<string>();
  for (const ref of references(task, home)) {
    const path = join(home, ref.area, ref.file);
    if (seen.has(path)) continue;
    seen.add(path);
    try {
      if (!(await lstat(root)).isDirectory() || !(await lstat(home)).isDirectory() || !(await lstat(join(home, ref.area))).isDirectory()) continue;
      const info = await lstat(path);
      if (!info.isFile() || info.nlink !== 1 || info.size === 0 || (ref.bytes !== undefined && info.size !== ref.bytes)) continue;
      const expected = join(await realpath(root), task.id, ref.area, ref.file);
      if (await realpath(path) !== expected) continue;
      out.push({ kind: "report", name: ref.name, path: expected, bytes: info.size, digest: ref.digest,
        dev: info.dev, ino: info.ino, modified: info.mtimeMs });
    } catch (error) {
      // A task can outlive its evidence, including the folder itself.
      if (!(error instanceof Error && "code" in error)) throw error;
    }
  }
  return out;
}

export async function* reportBytes(file: ReportFile) {
  await using handle = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  // Check the opened descriptor too: a move between the lookup and open must not redirect a read.
  const info = await handle.stat();
  if (!info.isFile() || info.nlink !== 1 || info.dev !== file.dev || info.ino !== file.ino || info.size !== file.bytes ||
    info.mtimeMs !== file.modified || await realpath(file.path) !== file.path) throw new Error("File changed");
  yield* handle.createReadStream({ autoClose: false, end: file.bytes - 1 });
}
