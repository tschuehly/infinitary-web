/** `infinitary-axi` as the server uses it: each verb an argument list, never a shell. */
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Attached } from "./attachments.ts";

export type Action = {
  id: string;
  label: string;
  default?: boolean;
  danger?: boolean;
  declines?: boolean;
  variant?: string;
  effect?: { kind?: string; mode?: string; target?: string; op?: string; arg?: string };
};

/** One answer of a footer press, in the shape of Infinitary's `cardAnswerSchema` (src/shared/cardAnswers.ts). */
export type CardAnswer = { name: string; values: string[]; changed: boolean; json?: true; written?: string };

export type MediaPiece = { contentType: string; size: number; data: string };

export type CardFile = { id: string; name: string; bytes: number; sha256: string };
type FilePiece = Omit<CardFile, "id"> & { offset: number; data: string };

/** The full detail stays on the server; only the model label and verified downloads reach the record. */
export type TaskDetail = {
  id: string;
  key: string;
  modelLabel?: string | null;
  cards: { id: string; files?: CardFile[]; pictures?: { src: string; sha256?: string }[] }[];
  events: { kind: string; actor: string; text: string; at?: number }[];
  plan?: { items: { label: string; state: string }[]; at: number } | null;
  liveValidation?: { rows: { evidence: { id: string; file: string; digest: string; bytes: number }[] }[] };
};

/** The fields of the app's own card record that the page draws. */
export type Card = {
  id: string;
  taskId?: string;
  author?: string;
  title: string;
  meta?: string;
  /** The author's display name for the model at issue time, not the task's current assignment. */
  model?: string;
  body: string;
  actions: Action[];
  createdAt?: number;
  /** Raised above the rest when a put-off card comes back; the stack sorts by it first. */
  priority?: number;
  /** The author declared it takes the stage when it arrives. */
  holdsPlace?: boolean;
  minimized?: boolean;
  awaiting?: "answer" | "close-out";
  sentBackAt?: number;
  status?: "streaming" | "ready";
  /** How wide the Mac draws the card; absent means wide. */
  width?: "regular" | "wide" | "full";
  noteDone?: { label: string };
  ended?: { line: string };
  answeredBy?: string;
  currentUpdateId?: string;
  currentUpdateSeen?: boolean;
  offerId?: string;
  lifecycleId?: string;
  replies?: boolean;
  risk?: unknown;
  reviewTaskId?: string;
  requiredActions?: { title: string; instructions?: string[] }[];
  files?: CardFile[];
  pictures?: { id: string; sha256?: string }[];
  attachment?: unknown;
};

export type Reply = { who: string; at: string; text: string };

export type Board = {
  projects: { id: string; key: string; name: string }[];
  tasks: {
    id: string;
    key: string;
    model?: string | null;
    projectId?: string;
    title?: string;
    activity?: string | null;
    closedReason?: string | null;
    delivery?: { landedMode?: string; ci?: string } | null;
  }[];
};

/** The part of `inf:quota:snapshot` the page draws. The account's email (`accountLabel`, `account`) is left out on purpose. */
export type Quota = {
  providers: {
    label: string;
    panelAccountLabel?: string;
    plan?: string;
    status: string;
    stale?: boolean;
    detail?: string;
    windows: { label: string; percentRemaining?: number; resetText?: string; resetsAtMs?: number }[];
    credits?: { state: string; balance?: string; usedPercent?: number; unlimited?: boolean };
  }[];
} | null;

export type Picture = { mimeType: string; data: string; name?: string };

type Said = { text: string; words?: string; problem?: boolean; withdrawn?: boolean; eligibility?: "completed" | "queued" };
type Turn = { you: string; words?: string; askId?: string; reply: Said | null };
export type LastTurn = Turn & { previous?: Turn | null };

export type RoundCard = { id: string; title: string; presentation: string; taskKey?: string };
export type Round = { id: string; at: number } & (
  | { kind: "message"; you: string; words?: string; reply: Said | null; through?: "command"; takenBack?: boolean }
  | { kind: "choice"; card: RoundCard; label: string }
  | {
      kind: "reply";
      card: RoundCard;
      you: string;
      words?: string;
      answer: { who: string; text: string } | null;
      reply?: Said | null;
    }
);
export type Cursor = { at: number; id: string };

export type FeedLine = { kind: string; text: string; at: number; taskKey?: string };
export type TaskLine = { key: string; title: string; lane: string; activity: string };
export type TaskRecord = {
  key: string;
  title: string;
  status: string;
  lane: string;
  activity: string;
  goal: string | null;
  outcome?: string;
  blocked_by: string[];
};

export type Watched = {
  cursor?: string | number;
  changes?: { channel: string; summary?: string }[];
  reloaded?: boolean;
};

/** The two ids that name which version of a card was shown. */
export type Submission = { offerId?: string; lifecycleId?: string };

export class AxiFailure extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

/** The major of Infinitary's client contract this server was written against; a new major may rename or redefine requests. */
export const PROTOCOL_MAJOR = 16;
/** The app can update under a running server, so a passed check is not kept for good. */
const CHECK_MS = 60_000;

/** Errors print as TOON lines even with `--json`; a quoted value there is quoted as JSON is. */
function toonField(output: string, name: string): string | undefined {
  const raw = new RegExp(`^${name}: (.*)$`, "m").exec(output)?.[1];
  if (!raw?.startsWith('"')) return raw;
  try {
    return String(JSON.parse(raw));
  } catch {
    return raw;
  }
}

/** The version `card show` prints and `card act --version` takes back. */
export function versionOf(card: Submission): string {
  return card.offerId || card.lifecycleId ? `${card.offerId ?? ""}/${card.lifecycleId ?? ""}` : "";
}

/** Ids reach the command as positional words, where a leading hyphen would read as a flag. */
export function isId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_][A-Za-z0-9._:-]{0,255}$/.test(value);
}

/** An empty list is left out. */
const filled = (attached: Attached) => Object.fromEntries(Object.entries(attached).filter(([, list]) => list.length));

export function axi(command: string) {
  let checked: Promise<void> | undefined;
  let checkedAt = 0;
  function supported(): Promise<void> {
    if (checked && Date.now() - checkedAt < CHECK_MS) return checked;
    checkedAt = Date.now();
    const checking = call<{ value: { protocolVersion?: unknown } }>(["api", "inf:app:healthcheck", "--json"]).then(({ value }) => {
      const version = String(value?.protocolVersion);
      if (Number.parseInt(version, 10) !== PROTOCOL_MAJOR)
        throw new AxiFailure(
          `This Infinitary speaks protocol ${version}; infinitary-web needs ${PROTOCOL_MAJOR}.x. Update the older one.`,
          "WRONG_PROTOCOL",
        );
    });
    checked = checking;
    // A failure is not kept: the next call asks again.
    checking.catch(() => {
      if (checked === checking) checked = undefined;
    });
    return checking;
  }

  async function run<T>(args: string[], signal?: AbortSignal): Promise<T> {
    await supported();
    return call<T>(args, signal);
  }

  function call<T>(args: string[], signal?: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      execFile(
        command,
        args,
        // A picture arrives as base64 inside the JSON answer.
        { timeout: 70_000, maxBuffer: 96 * 1024 * 1024, signal },
        (error, stdout) => {
          if (!error) {
            try {
              resolve(JSON.parse(stdout) as T);
            } catch {
              reject(new AxiFailure("infinitary-axi answered something other than JSON", "BAD_ANSWER"));
            }
            return;
          }
          const code = toonField(stdout, "code") ?? "FAILED";
          reject(new AxiFailure(toonField(stdout, "error") ?? "infinitary-axi did not run", code));
        },
      );
    });
  }

  const api = async <T>(channel: string, ...args: string[]): Promise<T> =>
    (await run<{ value: T }>(["api", channel, "--string", "--json", ...(args.length ? ["--", ...args] : [])])).value;

  /**
   * Objects and attachments go through a file only this account can read: an
   * argument list is visible to every program and has a length limit.
   */
  async function send<T>(channel: string, values: unknown[]): Promise<T> {
    const folder = await mkdtemp(join(tmpdir(), "infinitary-web-"));
    try {
      const file = join(folder, "input.json");
      await writeFile(file, JSON.stringify(values), { mode: 0o600 });
      return (await run<{ value: T }>(["api", channel, "--input", file, "--json"])).value;
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }

  return {
    supported,
    /** Body, buttons and version from one snapshot, so a press names exactly what was drawn. */
    cards(): Promise<Card[]> {
      return api("inf:cards:list");
    },
    board(): Promise<Board> {
      return api("inf:tasks:board");
    },
    async modelNames(): Promise<Map<string, string>> {
      type Model = { provider: string; id: string; label: string };
      const { models, byName = [] } = await api<{ models: Model[]; byName?: Model[] }>("inf:models:slots");
      // A custom model id can itself contain a slash. Match the entire offering key.
      return new Map([...models, ...byName].map(({ provider, id, label }) => [`${provider}/${id}`, label]));
    },
    live(taskId: string): Promise<{ taskId: string; text: string; since: number | null }> {
      return api("inf:tasks:crewmate:live", taskId);
    },
    seen(id: string, lifecycleId: string, updateId: string): Promise<unknown> {
      return send("inf:cards:seen-update", [id, lifecycleId, updateId]);
    },
    quota(): Promise<Quota> {
      return api("inf:quota:snapshot");
    },
    // The CLI's thread projection loses the revision marker needed to distinguish an answer from an edit.
    async noticeThread(id: string) {
      return (await api<{ messages: { who: string; text: string; revision?: unknown }[] }>("inf:cards:thread", id)).messages;
    },
    async thread(id: string): Promise<Reply[]> {
      return (await run<{ replies: Reply[] }>(["card", "thread", "--limit", "500", "--json", "--", id])).replies;
    },
    taskDetail(id: string): Promise<TaskDetail> {
      return api("inf:tasks:detail", id);
    },
    async filePiece(card: string, file: string, offset: number, signal: AbortSignal): Promise<FilePiece> {
      // Without --string the command parses each argument as JSON, including the numeric offset.
      const args = [card, file, offset].map((value) => JSON.stringify(value));
      return (await run<{ value: FilePiece }>(["api", "inf:cards:file", "--json", "--", ...args], signal)).value;
    },
    picture(name: string): Promise<{ contentType: string; data: string }> {
      return api("inf:cards:picture", name);
    },
    /** One piece of a recording the card names; Infinitary answers at most 1,048,576 bytes a call. */
    async media(name: string, offset: number, length: number, signal?: AbortSignal): Promise<MediaPiece> {
      // Without --string the command parses each argument as JSON, including the numbers.
      const args = [name, offset, length].map((value) => JSON.stringify(value));
      return (await run<{ value: MediaPiece }>(["api", "inf:cards:media", "--json", "--", ...args], signal)).value;
    },
    typeface(name: string): Promise<{ contentType: string; data: string }> {
      return api("inf:cards:typeface", name);
    },
    /**
     * A footer press that carries a card's staged settings, which `card act --answer` refuses as no question
     * of the body. The core answers a stale offer with `refusal` rather than an error, as `card act` reads it.
     */
    async actWith(id: string, action: string, version: Submission, answers: CardAnswer[], reading: "fresh" | "fallback"): Promise<{ window?: string }> {
      const result = await send<{ effect?: { target?: string }; refusal?: string } | null>("inf:cards:act", [
        id,
        action,
        "chrome",
        answers.length ? { answers } : null,
        { id: `web-${crypto.randomUUID()}`, ...version, reading },
      ]);
      if (result?.refusal) throw new AxiFailure(result.refusal, "REFUSED");
      const target = result?.effect?.target;
      return target ? { window: `This button opens ${target} in Infinitary's window; open it there.` } : {};
    },
    act(id: string, action: string, version: string, answers: [string, string][]): Promise<{ window?: string }> {
      const flags = answers.flatMap(([name, value]) => ["--answer", `${name}=${value}`]);
      return run(["card", "act", "--version", version, ...flags, "--json", "--", id, action]);
    },
    /** A note's own button (Got it, or Done), with whatever its field holds. */
    noteDone(id: string, version: Submission, words: string): Promise<unknown> {
      const written = { name: "anything_else", values: [], changed: true, written: words };
      return send("inf:cards:note-done", [
        id,
        { id: crypto.randomUUID(), ...version, reading: "none" },
        ...(words ? [{ answers: [written] }] : []),
      ]);
    },
    reply(id: string, words: string): Promise<unknown> {
      return run(["card", "reply", "--json", "--", id, words]);
    },
    replyWithAttached(id: string, text: string, attached: Attached): Promise<unknown> {
      return send("inf:cards:reply", [id, { text, ...filled(attached) }]);
    },
    setAside(id: string, aside: boolean): Promise<unknown> {
      return send("inf:cards:minimize", [id, aside]);
    },
    say(words: string, card: string | undefined): Promise<unknown> {
      return run(["say", ...(card ? ["--card", card] : []), "--json", "--", words]);
    },
    /** `say` takes no attachments, so a message with them goes to the request it wraps. */
    converse(text: string, attached: Attached, card: string | undefined): Promise<unknown> {
      return send("inf:converse", [{ text, ...filled(attached), ...(card ? { visibleCardId: card } : {}) }]);
    },
    lastTurn(): Promise<LastTurn | null> {
      return api("inf:conversation:last-turn");
    },
    async busy(): Promise<boolean> {
      return (await api<{ busy: boolean }>("inf:conversation:state")).busy;
    },
    /** Newest first, 30 rounds a page, the app's own page size. */
    rounds(before: Cursor | undefined): Promise<{ rounds: Round[]; more: boolean }> {
      return send("inf:conversation:thread", [{ limit: 30, ...(before ? { before } : {}) }]);
    },
    feed(): Promise<FeedLine[]> {
      return api("inf:feed:recent");
    },
    async tasks(): Promise<TaskLine[]> {
      return (await run<{ tasks: TaskLine[] }>(["task", "list", "--limit", "5000", "--json"])).tasks;
    },
    task(key: string): Promise<TaskRecord> {
      return run(["task", "show", "--full", "--json", "--", key]);
    },
    /** Without a cursor it answers at once with one; with one it waits for the next change. */
    watch(after: Watched["cursor"], signal: AbortSignal): Promise<Watched> {
      const from = after === undefined ? ["--for", "0"] : ["--for", "50", "--after", String(after)];
      // `activity` is `inf:event`, which carries the conversation and task changes; `tasks` is the board itself.
      return run(["watch", "--only", "cards,activity,tasks", ...from, "--json"], signal);
    },
  };
}

export type Axi = ReturnType<typeof axi>;
