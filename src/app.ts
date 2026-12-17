import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { routePath } from "hono/route";
import { streamSSE } from "hono/streaming";
import type { Decision } from "./access.ts";
import { type Admin, signedInAt } from "./admin.ts";
import { type Axi, AxiFailure, type Board, type Card, type CardAnswer, isId, versionOf } from "./axi.ts";
import { carriesMedia, FRAME_FILES, FRAME_POLICY, frameDocument, isFramed, MEDIA_NAME } from "./frame.ts";
import { activityFragment, adminFragment, cardFragment, conversationFragment, homePage, kindOf, messagePage, page, pagerFragment, recordFragment, signInPage, talkFragment, tasksFragment, threadFragment, usageFragment } from "./pages.ts";
import { type Attached, attached } from "./attachments.ts";
import { cardDownloads, download, downloadId, taskDownloads } from "./downloads.ts";
import { commandReason, type FailureEnv, logFailures } from "./failure-log.ts";
import { keepSecrets } from "./door.ts";
import { isKeep, isSecretApproval, keepInput, SECRET_APPROVAL_NOTICE } from "./secrets.ts";
import { liveFeed, type LiveEvent } from "./live.ts";
import { withMemory } from "./memory.ts";
import { available } from "./notices.ts";
import { pushService, type PushOptions } from "./push.ts";

const SESSION = "__Host-axr";
const REPEAT_MS = 60_000;
/** The longest message the app takes (`PhoneLimits.text`), and the longest reply with attachments. */
const SAY_CHARS = 20_000;
const REPLY_CHARS = 4_000;
const { limits } = globalThis.axrLanes;
const base64Chars = (bytes: number) => Math.ceil(bytes / 3) * 4;
/** The fullest message the lanes allow, about 93 MB: every photo, every text file and the other files. */
const BODY_BYTES =
  limits.pictures * limits.pictureChars +
  limits.texts * base64Chars(limits.textBytes) +
  base64Chars(limits.fileBytes) +
  128 * 1024;
const VERSION = /^[A-Za-z0-9_-]*\/[A-Za-z0-9_-]*$/;
/** The service refuses an Access token older than this many seconds (tschuehly-config README "Vacation"). */
const ADMIN_TOKEN_SECONDS = 120;
const REQUEST_ID = /^[0-9a-f]{32}$/;
const TASK_KEY = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
/** The most `inf:cards:media` answers a call, and so the most one range request gets. */
const MEDIA_PIECE = 1024 * 1024;
/** What each recording kind may be (docs/contract.json, inf:cards:media); anything else is no recording. */
const MEDIA_TYPES: Record<string, string> = { mp4: "video/mp4", gif: "image/gif", m4a: "audio/mp4", mp3: "audio/mpeg", wav: "audio/wav" };
/** Infinitary's CARD_ANSWERS_MAX_BYTES: a footer press's answers weigh at most 64 KiB of JSON. */
const ANSWERS_BYTES = 64 * 1024;
const ANYTHING_ELSE = "anything_else";

/**
 * A footer press's answers in Infinitary's own shape: a named field's values as `card act --answer`
 * gives them, the card field's words as written, and each staged setting as JSON (frameFormScript.ts).
 */
function chromeAnswers(pairs: [string, string][], staged: [string, string][]): CardAnswer[] {
  const named = new Map<string, string[]>();
  const settings = new Set(staged.map(([name]) => name));
  for (const [name, value] of pairs) if (!settings.has(name)) named.set(name, [...(named.get(name) ?? []), value]);
  return [
    ...[...named].map(([name, values]): CardAnswer =>
      name === ANYTHING_ELSE
        ? { name, values: [], changed: true, written: values.join("\n") }
        // An emptied checkbox question sends no values, as the window sends one emptied by hand.
        : { name, values: values.filter((value) => value !== ""), changed: true }),
    ...staged.map(([name, json]): CardAnswer => ({ name, values: [json], changed: true, json: true })),
  ];
}

const POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  // Card drawings are painted with style attributes.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self'",
  // A demo plays from the card's media route; a framed body's from a blob the page hands its frame.
  "media-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  // A body that runs its own code is drawn in a sandboxed frame from this server (src/frame.ts).
  "frame-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

// Read once and kept: the page HTML is fixed when the process starts, so a public
// file read later (after a checkout moves) would pair old HTML with new scripts.
const kept = new Map<string, Buffer<ArrayBuffer>>();
const file = (name: string) => {
  let bytes = kept.get(name);
  if (!bytes) kept.set(name, (bytes = readFileSync(new URL(`../public/${name}`, import.meta.url))));
  return bytes;
};
const asset = (name: string) => file(name).toString("utf8");
const STYLES = ["vendor/tokens.css", "vendor/fonts.css", "vendor/card.css", "app.css"];
const SCRIPTS = ["theme.js", "lanes.js", "mate.js", "notifications.js", "app.js", "sw.js"];
for (const name of [...STYLES, ...SCRIPTS]) file(name);
/**
 * Names the page code this process serves: the public files and the server's own source, which draws the
 * fragments. A page that was drawn by another code reloads itself when idle (see `public/app.js`).
 */
function codeOf(): string {
  const hash = createHash("sha256");
  for (const name of [...STYLES, ...SCRIPTS, ...FRAME_FILES]) hash.update(file(name));
  const source = new URL("./", import.meta.url);
  for (const name of readdirSync(source).filter((one) => one.endsWith(".ts")).sort())
    hash.update(readFileSync(new URL(name, source)));
  return hash.digest("base64url").slice(0, 16);
}
const FONTS = new Set(
  ["spacegrotesk", "jetbrainsmono-normal", "jetbrainsmono-italic"].flatMap((face) => [
    `${face}-latin.woff2`,
    `${face}-latin-ext.woff2`,
  ]),
);

/**
 * The Mac's stack order (Infinitary's `compareStack`): highest priority first, then oldest
 * first, so a new card goes last and a revision, which keeps its creation time, keeps its
 * place. Put-aside cards wait apart, newest first, as the Mac's list folds them.
 */
function stage(cards: Card[], board?: Board) {
  const tasks = new Map(board?.tasks.map((task) => [task.id, task]));
  const stacked = cards.toSorted((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0));
  // The list draws a row from these alone, so no card body is read for it.
  const row = (card: Card) => ({
    id: card.id,
    version: versionOf(card),
    title: card.title,
    at: card.createdAt ?? 0,
    kind: kindOf(card),
    model: card.model,
    ...(card.noteDone && !card.actions.length ? { noteDone: card.noteDone.label } : {}),
    ...(card.taskId && tasks.has(card.taskId) ? { taskKey: tasks.get(card.taskId)!.key } : {}),
    ...workOf(card, card.taskId && tasks.get(card.taskId)?.activity),
    ...(card.awaiting === "answer" ? { waitingAnswer: true } : {}),
    ...(card.currentUpdateId ? { updateId: card.currentUpdateId, seen: card.currentUpdateSeen === true } : {}),
    ...(card.holdsPlace ? { holdsPlace: true } : {}),
  });
  return {
    // Delivery can settle while a question keeps the task open. Keep the same id through closure.
    merged: board?.tasks.filter(({ delivery, closedReason }) =>
      delivery?.landedMode || delivery?.ci === "merged" || closedReason === "merged" || closedReason === "landed",
    ).map((task) => task.id),
    crew: board?.tasks.filter((task) => task.activity === "running").length,
    cards: stacked.filter((card) => !card.minimized).map(row),
    aside: cards.filter((card) => card.minimized).toSorted((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)).map(row),
  };
}

function workOf(card: Card, activity?: string | null) {
  if (card.ended || card.replies === false) return {};
  if (card.author === "firstmate" || card.answeredBy === "firstmate") return { mate: true };
  if ((card.author === "crewmate" || card.answeredBy === "crewmate") && card.taskId &&
      (activity === "starting" || activity === "running")) return { working: activity, taskId: card.taskId };
  return {};
}

export type Options = {
  axi: Axi;
  /** Answers who is asking; `signedIn` says whether the request holds the key's session. */
  gate: (c: Context, signedIn: boolean) => Promise<Decision>;
  lanKey: string;
  /** Only the Mac service, never a development preview, can read local report copies. */
  taskRoot?: string;
  /** Only the Mac service supplies the real local door. Previews never default to it. */
  doorFolder?: string;
  /** The Mac's admin approval service; without it the Admin tab says it is not reachable. */
  admin?: Admin;
  push?: PushOptions;
  log?: (line: string) => void;
  /** Names the page code; a test sets it to stand for a merged change. */
  code?: string;
};

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

export function sameKey(typed: string, key: string): boolean {
  const plain = (value: string) => Buffer.from(value.replace(/[^a-z0-9]/gi, "").toLowerCase());
  const a = plain(typed);
  const b = plain(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createApp({ axi: direct, gate, lanKey, taskRoot, doorFolder, admin, push, log = () => {}, code = codeOf() }: Options) {
  const token = randomBytes(24).toString("base64url");
  // Derived from the key, so a restart keeps devices signed in and a new key signs them out.
  const session = createHmac("sha256", lanKey).update("infinitary-web session").digest("base64url");
  const pressed = new Map<string, number>();
  const live = liveFeed(direct);
  const axi = withMemory(direct, live);
  const availableCards = async (fresh = false) => (await (fresh ? axi.refreshCards() : axi.cards())).filter(available);
  const app = new Hono<FailureEnv>();
  // A body limit can replace the raw request, but not the context that passed the gate.
  const via = new WeakMap<Context, string>();

  const words = (failure: unknown): { message: string; code: string } => {
    if (!(failure instanceof AxiFailure)) return { message: "infinitary-web failed", code: "FAILED" };
    if (failure.code === "NO_CHANNEL") return { message: "Infinitary is closed on the Mac", code: failure.code };
    return { message: failure.message, code: failure.code };
  };
  const isVersion = (version: unknown): version is string =>
    // Without a version the app cannot refuse a press on a redrawn card.
    typeof version === "string" && VERSION.test(version) && version !== "/" && !version.startsWith("-");

  /** A press the page sends twice within a minute reaches Infinitary once; a refused one may be retried. */
  async function once(c: Context, press: string[], deliver: () => Promise<object>) {
    const key = JSON.stringify(press);
    const now = Date.now();
    for (const [one, at] of pressed) if (now - at >= REPEAT_MS) pressed.delete(one);
    if (pressed.has(key)) return c.json({ repeated: true });
    pressed.set(key, now);
    try {
      return c.json(await deliver());
    } catch (failure) {
      pressed.delete(key);
      throw failure;
    }
  }
  const send = (c: Context, title: string, content: string, status: 200 | 401 | 502 = 200) =>
    c.html(page(title, token, content, code), status);

  app.use(logFailures(log));

  app.use(async (c, next) => {
    c.header("Content-Security-Policy", POLICY);
    c.header("Referrer-Policy", "same-origin");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Cache-Control", "no-store");

    const cookie = getCookie(c, SESSION) ?? "";
    const signedIn = cookie.length === session.length && timingSafeEqual(Buffer.from(cookie), Buffer.from(session));
    const decision = await gate(c, signedIn);
    if (decision.allow) via.set(c, decision.via);
    const keeping = c.req.method === "POST" && routePath(c, -1) === "/cards/:id/keep";
    const path = c.req.path;
    const open = path === "/signin" || path === "/app.css" || path === "/app.js" || path === "/manifest.webmanifest" || /^\/icons\/(180|192|512)\.png$/.test(path) || path === "/htmx.js" || path === "/hx-sse.js";
    if (!decision.allow && !(decision.signIn && open)) {
      if (decision.signIn && c.req.method === "GET" && path === "/") return c.redirect("/signin");
      if (keeping) return c.json({ kept: false, words: "Check your sign-in and network." }, decision.signIn ? 401 : 403);
      return c.text(`Refused: ${decision.reason}.`, decision.signIn ? 401 : 403);
    }
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      // The tailnet identity travels with any request the device makes, so a
      // change also proves it came from a page this server drew.
      const host = c.req.header("host") ?? "";
      if (c.req.header("origin") !== `https://${host}`) {
        c.set("failureReason", "origin");
        if (keeping) return c.json({ kept: false, words: "Refused: another site." }, 403);
        return c.text("Refused: another site.", 403);
      }
      const given =
        c.req.header("x-axr-token") ?? (path === "/signin" ? String((await c.req.parseBody()).token ?? "") : "");
      if (given !== token) {
        c.set("failureReason", "stale-page");
        if (keeping) return c.json({ kept: false, words: "Reload this page before saving. Nothing was sent to Secrets." }, 403);
        return c.json({ error: "This page is old.", code: "STALE_PAGE" }, 403);
      }
    }
    await next();
  });

  const notifications = push && pushService(app, push, (c) => via.get(c)!, live, direct, log);

  app.get("/manifest.webmanifest", (c) => c.json({
    name: "Infinitary Web (unofficial)", short_name: "Infinitary Web", start_url: "/",
    display: "standalone", display_override: ["fullscreen", "standalone"],
    background_color: "#070a12", theme_color: "#070a12",
    icons: [180, 192, 512].map((size) => ({ src: `/icons/${size}.png`, sizes: `${size}x${size}`, type: "image/png" })),
  }, 200, { "Content-Type": "application/manifest+json" }));
  app.get("/icons/:size", (c) => {
    const size = c.req.param("size");
    if (!["180.png", "192.png", "512.png"].includes(size)) return c.notFound();
    return c.body(file(`icons/${size}`), 200, { "Content-Type": "image/png" });
  });
  app.get("/htmx.js", (c) => c.body(readFileSync(new URL("../node_modules/htmx.org/dist/htmx.min.js", import.meta.url)), 200, { "Content-Type": "text/javascript; charset=utf-8" }));
  app.get("/hx-sse.js", (c) => c.body(readFileSync(new URL("../node_modules/htmx.org/dist/ext/hx-sse.min.js", import.meta.url)), 200, { "Content-Type": "text/javascript; charset=utf-8" }));

  app.get("/app.css", (c) =>
    c.body([...STYLES, "body.css"].map(asset).join("\n"), 200, { "Content-Type": "text/css; charset=utf-8" }),
  );
  for (const name of SCRIPTS)
    app.get(`/${name}`, (c) => c.body(asset(name), 200, { "Content-Type": "text/javascript; charset=utf-8" }));
  app.get("/fonts/:name", (c) => {
    const name = c.req.param("name");
    if (!FONTS.has(name)) return c.notFound();
    return c.body(file(`fonts/${name}`), 200, { "Content-Type": "font/woff2", "Cache-Control": "max-age=31536000" });
  });

  // A page that kept its key across a server restart asks for the new one here, then sends its press again.
  app.get("/page", (c) => c.json({ token, code }));

  app.get("/signin", (c) => send(c, "Sign in", signInPage(token, false)));
  app.post("/signin", async (c) => {
    if (!sameKey(String((await c.req.parseBody()).key ?? ""), lanKey))
      return send(c, "Sign in", signInPage(token, true), 401);
    setCookie(c, SESSION, session, {
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "Strict",
      maxAge: 60 * 60 * 24 * 365,
    });
    return c.redirect("/", 303);
  });

  /** The card with the task key its head names; a first mate card has none. */
  async function drawn(card: Card): Promise<string> {
    const [board, thread] = await Promise.all([axi.board(), axi.thread(card.id)]);
    return cardFragment(card, board.tasks.find((task) => task.id === card.taskId)?.key, thread);
  }
  const find = async (id: string) => (isId(id) ? (await availableCards()).find((one) => one.id === id) : undefined);

  const unavailable = (message: string) => new AxiFailure(message, "CARD_UNAVAILABLE");
  // Only choices carry a version to Infinitary. Check all other destinations past the watch cache.
  // A revision keeps its thread; a new opening with the same id does not.
  async function destination(id: string, version: unknown, kind: "choice" | "reply" | "aside" | "hint") {
    const cards = await (kind === "choice" ? axi.cards() : axi.refreshCards());
    const card = cards.find((one) => one.id === id);
    const sameOpening = version === undefined ||
      (typeof version === "string" && (version.split("/")[1] ?? "") === (card?.lifecycleId ?? ""));
    if (kind === "hint") return card && sameOpening && available(card) ? card : undefined;
    if (!card || !sameOpening) throw unavailable("That card closed.");
    if (!available(card)) throw unavailable("That card is not ready yet.");
    return card;
  }

  async function home(c: Context, wanted?: string, life?: string) {
    let cards: Card[];
    try {
      cards = await availableCards(wanted !== undefined);
    } catch (failure) {
      if (!(failure instanceof AxiFailure) || failure.code !== "NO_CHANNEL") throw failure;
      // The page still opens, saying the Mac app is out of reach.
      return send(c, "Home", homePage(undefined, "", !!notifications), 502);
    }
    // Redirecting a stale tap to Home could mark a replacement read if it leads the deck.
    if (wanted && life && !cards.some((card) => card.id === wanted && card.lifecycleId === life)) return c.redirect("/notice-ended");
    if (wanted !== undefined && !cards.some((card) => card.id === wanted)) return c.redirect("/");
    const now = stage(cards, await axi.board());
    const first = wanted ?? now.cards[0]?.id;
    const card = cards.find((one) => one.id === first);
    return send(c, card?.title ?? "Home", homePage(now, card ? await drawn(card) : "", !!notifications));
  }

  app.get("/", (c) => home(c, c.req.query("card"), c.req.query("life")));
  app.get("/notice-ended", (c) => send(c, "Notification", messagePage("That card closed.")));
  app.get("/cards/:id", (c) => home(c, c.req.param("id")));
  app.get("/home", async (c) => c.json(stage(await availableCards(), await axi.board())));
  app.get("/cards/:id/fragment", async (c) => {
    const card = await find(c.req.param("id"));
    return card ? c.html(await drawn(card)) : c.json({ code: "CARD_UNAVAILABLE" }, 404);
  });
  app.get("/cards/:id/thread", async (c) => {
    const card = await find(c.req.param("id"));
    return card ? c.html(threadFragment(await axi.thread(card.id), card.currentUpdateId)) : c.json({ code: "CARD_UNAVAILABLE" }, 404);
  });

  app.get("/cards/:id/live", async (c) => {
    const card = await find(c.req.param("id"));
    if (!card || card.minimized || !card.taskId || versionOf(card) !== c.req.query("version")) return c.json(null);
    const task = (await axi.board()).tasks.find((one) => one.id === card.taskId);
    if (!task || workOf(card, task.activity).working !== "running") return c.json(null);
    // The board names activity, not the current step. Read the latter only on entry or a step change.
    const [live, detail] = await Promise.all([
      axi.live(task.id), c.req.query("step") === "1" ? axi.taskDetail(task.id).catch(() => undefined) : undefined,
    ]);
    const since = live.since;
    if (live.taskId !== task.id || since === null) return c.json(null);
    const progress = detail?.events.findLast((event) => event.kind === "progress" && (event.at ?? 0) >= since);
    const step = detail?.plan?.items.find((item) => item.state === "current")?.label ?? progress?.text;
    return c.json({ taskId: task.id, text: live.text, step });
  });
  app.post("/cards/:id/seen", async (c) => {
    const id = c.req.param("id");
    const { version, updateId } = await c.req.json<{ version: unknown; updateId: unknown }>();
    if (!isId(id) || !isVersion(version) || typeof updateId !== "string" || !updateId || updateId.length > 64)
      return c.json({ error: "Invalid card update." }, 400);
    const card = (await availableCards(true)).find((one) => one.id === id);
    if (!card?.lifecycleId || card.minimized || versionOf(card) !== version || card.currentUpdateId !== updateId)
      return c.json({ error: "That update is no longer on the card." }, 409);
    if (!card.currentUpdateSeen) await axi.seen(id, card.lifecycleId, updateId);
    return c.json({});
  });

  let talkDrawing: Promise<string> | undefined;
  function drawTalk(): Promise<string> {
    if (!talkDrawing) talkDrawing = Promise.all([axi.lastTurn(), axi.busy()]).then(([turn, busy]) => talkFragment(turn, busy)).finally(() => { talkDrawing = undefined; });
    return talkDrawing;
  }
  app.get("/talk/fragment", async (c) => c.html(await drawTalk()));
  app.get("/talk", async (c) => {
    const [turn, busy] = await Promise.all([axi.lastTurn(), axi.busy()]);
    // Oldest first, as they are drawn above the message box.
    const rounds = [turn?.previous, turn].flatMap((one) =>
      one ? [{ you: one.words ?? one.you, reply: one.reply?.text ?? null, problem: one.reply?.problem === true }] : [],
    );
    return c.json({ rounds, busy });
  });
  app.get("/fragments/conversation", async (c) => {
    const pages = Math.max(1, Number.parseInt(c.req.query("pages") ?? "1", 10) || 1);
    const first = await axi.rounds(undefined);
    const rounds = [...first.rounds];
    let more = first.more;
    for (let index = 1; index < pages && more && rounds.length; index++) {
      const last = rounds.at(-1)!;
      const next = await axi.rounds({ at: last.at, id: last.id });
      rounds.push(...next.rounds);
      more = next.more;
      if (!next.rounds.length) break;
    }
    const cards = stage(await availableCards());
    return c.html(conversationFragment(rounds, [...cards.cards, ...cards.aside].toSorted((a, b) => a.at - b.at), c.req.query("segment") === "cards", more));
  });
  app.get("/conversation", async (c) => {
    const at = Number(c.req.query("at"));
    const id = c.req.query("id");
    return c.json(await axi.rounds(at && id ? { at, id } : undefined));
  });
  app.get("/fragments/pager", (c) => {
    const number = (name: string) => Math.max(-1, Math.min(5000, Number.parseInt(c.req.query(name) ?? "-1", 10) || 0));
    return c.html(pagerFragment(number("at"), number("count"), number("aside"), number("unread"), number("ahead")));
  });
  app.get("/fragments/activity", async (c) => c.html(activityFragment((await axi.feed()).toSorted((a, b) => b.at - a.at).slice(0, 200).toReversed())));
  async function taskRows() {
    // A missing catalog must not prevent reading the board or opening a record.
    const [tasks, board, names] = await Promise.all([
      axi.tasks(), axi.board(), axi.modelNames().catch((failure) => {
        if (!(failure instanceof AxiFailure)) throw failure;
        return undefined;
      }),
    ]);
    const projects = new Map(board.projects.map((project) => [project.key, project.name]));
    const assignments = new Map(board.tasks.map((task) => [task.key, task.model]));
    return tasks.map((task) => ({
      ...task,
      project: projects.get(task.key.replace(/-\d+$/, "")) ?? "",
      model: names?.get(assignments.get(task.key) ?? ""),
    }));
  }
  async function taskExtras(source: Axi, key: string) {
    const id = (await source.board()).tasks.find((task) => task.key === key)?.id;
    if (!id || !/^[\w-]{1,64}$/.test(id)) return undefined;
    const detail = await source.taskDetail(id);
    if (detail.id !== id || detail.key !== key) return undefined;
    return { model: detail.modelLabel, files: await taskDownloads(detail, taskRoot) };
  }
  app.get("/fragments/tasks", async (c) => c.html(tasksFragment(await taskRows())));
  app.get("/fragments/tasks/:key", async (c) => {
    const key = c.req.param("key");
    if (!TASK_KEY.test(key)) return c.notFound();
    const [task, extras] = await Promise.all([axi.task(key), taskExtras(axi, key).catch((failure) => {
      if (!(failure instanceof AxiFailure)) throw failure;
      c.set("fileFailure", commandReason(failure));
      return undefined;
    })]);
    return c.html(recordFragment(task, extras?.files ?? [], extras?.model));
  });
  app.get("/fragments/usage", async (c) => c.html(usageFragment(await axi.quota())));
  app.get("/usage", async (c) => (c.req.header("accept")?.includes("text/html") ? home(c) : c.json(await axi.quota())));
  async function adminRequests() {
    try {
      return admin ? await admin.list() : undefined;
    } catch {
      return undefined;
    }
  }
  app.get("/fragments/admin", async (c) =>
    c.html(
      adminFragment(await adminRequests(), {
        via: via.get(c),
        signedInAt: signedInAt(c.req.header("cf-access-jwt-assertion")),
        now: Date.now() / 1000,
        maxAge: ADMIN_TOKEN_SECONDS,
      }),
    ),
  );
  app.get("/admin/count", async (c) => c.json({ count: (await adminRequests())?.length ?? null }));
  app.get("/admin", async (c) => {
    if (c.req.header("accept")?.includes("text/html")) return home(c);
    return c.json((await adminRequests()) ?? []);
  });
  // Only the Cloudflare address may decide: the service checks the browser's own Access token, which the
  // tailnet and the home network do not have. The token is passed on once and never kept or logged.
  app.post("/admin/requests/:id/:what", async (c) => {
    const { id, what } = c.req.param();
    const { digest } = await c.req.json<{ digest?: unknown }>().catch(() => ({ digest: undefined }));
    if (!REQUEST_ID.test(id) || (what !== "approve" && what !== "refuse") || typeof digest !== "string" || !digest)
      return c.json({ error: "That press cannot be sent.", code: "BAD_PRESS" }, 400);
    const accessToken = c.req.header("cf-access-jwt-assertion");
    if (via.get(c) !== "cloudflare" || !accessToken || !admin) {
      c.set("failureReason", "read-only");
      return c.json({ error: "Approving is offered only on the Cloudflare address.", code: "READ_ONLY" }, 403);
    }
    const refused: { value?: Response } = {};
    const sent = await once(c, ["admin", id, what, digest], async () => {
      const done = await admin.decide(id, what, digest, accessToken);
      if (!done.ok) {
        refused.value = c.json({ error: done.error, code: "ADMIN_REFUSED" }, done.status === 502 ? 502 : 409);
        throw new Error("refused");
      }
      return {};
    }).catch((failure: Error) => {
      if (!refused.value) throw failure;
      return refused.value;
    });
    return sent;
  });
  app.get("/activity", async (c) => {
    if (c.req.header("accept")?.includes("text/html")) return home(c);
    const lines = await axi.feed();
    return c.json(lines.toSorted((a, b) => b.at - a.at).slice(0, 200));
  });
  app.get("/tasks", async (c) => {
    if (c.req.header("accept")?.includes("text/html")) return home(c);
    return c.json(await taskRows());
  });
  app.get("/tasks/:key", async (c) => {
    const key = c.req.param("key");
    return TASK_KEY.test(key) ? c.json(await axi.task(key)) : c.notFound();
  });

  app.get("/downloads/:scope/:owner/:id", async (c) => {
    const { scope, owner, id } = c.req.param();
    if (c.req.method !== "GET" || !/^[\w-]{43}$/.test(id)) return c.notFound();
    try {
      // Re-read the owner, bypassing the watch cache even if a revision hasn't reached the page yet.
      const files = scope === "card" && isId(owner)
        ? (await direct.cards()).filter((card) => card.id === owner).flatMap(cardDownloads)
        : scope === "task" && TASK_KEY.test(owner) ? (await taskExtras(direct, owner))?.files ?? [] : [];
      const file = files.find((item) => downloadId(item) === id);
      if (!file) return c.notFound();
      const { body, headers } = await download(direct, file, c.req.raw.signal);
      return c.body(body, { status: 200, headers });
    } catch {
      // A refused read may quote a private file name or path.
      return c.text("This file is no longer available.", 404);
    }
  });

  app.get("/pictures/:name", async (c) => {
    const name = c.req.param("name");
    if (!/^[A-Za-z0-9_-]+\.(png|jpe?g|webp|gif)$/.test(name) || name.startsWith("-")) return c.notFound();
    const picture = await axi.picture(name);
    if (!picture.contentType.startsWith("image/")) return c.notFound();
    return c.body(Buffer.from(picture.data, "base64"), 200, { "Content-Type": picture.contentType });
  });

  // The document a framed body runs in: sealed by its own policy, whatever opens it.
  app.get("/cards/:id/frame", async (c) => {
    const card = await find(c.req.param("id"));
    if (!card || !isFramed(card.body)) return c.notFound();
    const html = await frameDocument(
      card.body,
      { theme: c.req.query("theme") === "light" ? "light" : "dark", compact: c.req.query("text") === "compact" },
      (kind, name) => (kind === "images" ? axi.picture(name) : axi.typeface(name)),
    );
    c.header("Content-Security-Policy", FRAME_POLICY);
    return c.html(html);
  });

  /**
   * A recording the open card names, read from the Mac a piece at a time and never kept: a range
   * request gets at most one piece, which is how a player asks; a plain request gets the whole file.
   */
  app.get("/cards/:id/media/:name", async (c) => {
    const name = c.req.param("name");
    const kind = MEDIA_NAME.exec(name)?.[1];
    const card = kind ? await find(c.req.param("id")) : undefined;
    if (!card || !carriesMedia(card.body, name)) return c.notFound();
    const signal = c.req.raw.signal;
    const read = async (offset: number, length: number) => {
      const piece = await axi.media(name, offset, length, signal);
      return piece.contentType === MEDIA_TYPES[kind!] ? { size: piece.size, bytes: Buffer.from(piece.data, "base64") } : undefined;
    };
    const headers = { "Content-Type": MEDIA_TYPES[kind!]!, "Accept-Ranges": "bytes" };
    const range = c.req.header("range");
    if (range !== undefined) {
      const asked = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      const unsatisfiable = (size: number | string) => c.body(null, 416, { "Content-Range": `bytes */${size}` });
      if (!asked || (!asked[1] && !asked[2])) return unsatisfiable("*");
      let start: number;
      let end: number;
      if (!asked[1]) {
        const whole = await read(0, 0);
        if (!whole) return c.notFound();
        start = Math.max(0, whole.size - Number(asked[2]));
        end = whole.size - 1;
      } else {
        start = Number(asked[1]);
        end = asked[2] ? Number(asked[2]) : Number.MAX_SAFE_INTEGER;
      }
      if (!Number.isSafeInteger(start) || end < start) return unsatisfiable("*");
      const piece = await read(start, Math.min(MEDIA_PIECE, end - start + 1));
      if (!piece) return c.notFound();
      if (start >= piece.size || !piece.bytes.length) return unsatisfiable(piece.size);
      return c.body(new Uint8Array(piece.bytes), 206, {
        ...headers,
        "Content-Range": `bytes ${start}-${start + piece.bytes.length - 1}/${piece.size}`,
      });
    }
    const first = await read(0, MEDIA_PIECE);
    if (!first) return c.notFound();
    let offset = first.bytes.length;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(first.bytes));
        if (offset >= first.size) controller.close();
      },
      async pull(controller) {
        const piece = await read(offset, Math.min(MEDIA_PIECE, first.size - offset));
        if (!piece?.bytes.length) return controller.error(new Error("The recording changed while it was read."));
        offset += piece.bytes.length;
        controller.enqueue(new Uint8Array(piece.bytes));
        if (offset >= first.size) controller.close();
      },
    });
    return c.body(stream, 200, { ...headers, "Content-Length": String(first.size) });
  });

  const keepLimit = bodyLimit({
    maxSize: 64 * 1024,
    onError: (c) => c.json({ kept: false, words: "The values are too large to save here (64 KB)." }, 413),
  });
  app.post("/cards/:id/keep", keepLimit, async (c) => {
    const route = via.get(c);
    if (!doorFolder || (route !== "tailnet" && route !== "lan" && route !== "cloudflare"))
      return c.json({ kept: false, words: "Saving is not available here." }, 403);
    const id = c.req.param("id");
    const data = await c.req.json<{ pass?: unknown; values?: unknown; version?: unknown }>().catch(() => null);
    if (!isId(id) || !isVersion(data?.version))
      return c.json({ kept: false, words: "This request cannot be saved." }, 400);
    try {
      const card = (await availableCards(true)).find((one) => one.id === id);
      const input = card && !card.minimized && versionOf(card) === data.version && keepInput(card, data.pass, data.values);
      if (!input) return c.json({ kept: false, words: "Check the latest card and fill in each secret." }, 409);
      const result = await keepSecrets(doorFolder, input);
      axi.forgetCards();
      return c.json(result, result.kept ? 200 : 409);
    } catch (error) {
      // Neither command output nor a parser or socket error belongs in a response about a secret.
      const closed = error instanceof AxiFailure && error.code === "NO_CHANNEL";
      return c.json({ kept: false, words: closed ? "Infinitary is closed on the Mac." : "Could not reach Infinitary on the Mac." }, 502);
    }
  });

  app.post("/cards/:id/act", async (c) => {
    const id = c.req.param("id");
    const { action, version, answers, staged, reading } = await c.req.json<{ action: unknown; version: unknown; answers: unknown; staged?: unknown; reading?: unknown }>();
    const pairs = Array.isArray(answers) ? answers : [];
    const settings = staged === undefined ? [] : staged;
    const pair = (one: unknown) => Array.isArray(one) && one.length === 2 && typeof one[0] === "string" && typeof one[1] === "string";
    if (
      !isId(id) ||
      !isId(action) ||
      !isVersion(version) ||
      !pairs.every((one) => pair(one) && /^[^=]+$/.test(one[0])) ||
      !Array.isArray(settings) ||
      !settings.every((one) => pair(one) && one[0] && one[0].length <= 128 && isJson(one[1]))
    )
      return c.json({ error: "That press cannot be sent.", code: "BAD_PRESS" }, 400);
    // Refuse old pages before once() can acknowledge a concurrent duplicate as a success.
    if (isSecretApproval(id, action)) throw unavailable(SECRET_APPROVAL_NOTICE);
    return once(c, [id, version, action], async () => {
      const card = await destination(id, version, "choice");
      if (card!.actions.some((one) => one.id === action && isKeep(one)))
        throw unavailable("Use the protected fields to save secrets.");
      if (!isFramed(card!.body)) return axi.act(id, action, version, pairs as [string, string][]);
      // A framed body's settings are no question `card act` knows, so its press goes as the window's own.
      const sent = chromeAnswers(pairs as [string, string][], settings as [string, string][]);
      if (Buffer.byteLength(JSON.stringify(sent)) > ANSWERS_BYTES) throw new AxiFailure("These answers are larger than Infinitary takes (64 KB).", "TOO_LARGE");
      const [offerId, lifecycleId] = version.split("/");
      return axi.actWith(id, action, { ...(offerId ? { offerId } : {}), ...(lifecycleId ? { lifecycleId } : {}) }, sent, reading === "fallback" ? "fallback" : "fresh");
    });
  });

  app.post("/cards/:id/done", async (c) => {
    const id = c.req.param("id");
    const { version, text } = await c.req.json<{ version: unknown; text: unknown }>();
    if (!isId(id) || !isVersion(version) || typeof text !== "string" || text.length > REPLY_CHARS)
      return c.json({ error: "That press cannot be sent.", code: "BAD_PRESS" }, 400);
    const [offerId, lifecycleId] = version.split("/");
    return once(c, [id, version, "note-done"], async () => {
      if (!(await destination(id, version, "choice"))?.noteDone) throw unavailable("That choice is no longer available.");
      await axi.noteDone(id, { ...(offerId ? { offerId } : {}), ...(lifecycleId ? { lifecycleId } : {}) }, text.trim());
      return {};
    });
  });

  const limit = bodyLimit({
    maxSize: BODY_BYTES,
    onError: (c) => c.json({ error: "Those attachments are too large.", code: "TOO_LARGE" }, 413),
  });
  const badAttachment = (c: Context<FailureEnv>, refused: string) => {
    c.set("failureReason", "attachment");
    return c.json({ error: refused, code: "BAD_ATTACHMENT" }, 400);
  };
  const count = (sent: Attached) => sent.images.length + sent.files.length + sent.attachedFiles.length;

  app.post("/cards/:id/reply", limit, async (c) => {
    const id = c.req.param("id");
    const { text, images, attachments, version } = await c.req.json<{ text: unknown; images?: unknown; attachments?: unknown; version?: unknown }>();
    const sent = attached(images, attachments);
    if ("refused" in sent) return badAttachment(c, sent.refused);
    if (!isId(id) || typeof text !== "string" || (!text.trim() && !count(sent)))
      return c.json({ error: "Write your reply first.", code: "BAD_REPLY" }, 400);
    if (count(sent) && text.trim().length > REPLY_CHARS)
      return c.json({ error: "A reply with attachments takes 4,000 characters.", code: "BAD_REPLY" }, 400);
    const card = await destination(id, version, "reply");
    if (card?.replies === false || card?.ended) throw unavailable("Replies are not available on that card.");
    if (count(sent)) await axi.replyWithAttached(id, text.trim(), sent);
    else await axi.reply(id, text.trim());
    return c.json({});
  });

  app.post("/cards/:id/aside", async (c) => {
    const id = c.req.param("id");
    const { aside, version } = await c.req.json<{ aside: unknown; version?: unknown }>();
    if (!isId(id) || typeof aside !== "boolean") return c.json({ error: "No such card.", code: "BAD_ASIDE" }, 400);
    await destination(id, version, "aside");
    await axi.setAside(id, aside);
    return c.json({});
  });

  app.post("/say", limit, async (c) => {
    const { text, images, attachments, card, version } = await c.req.json<{ text: unknown; images?: unknown; attachments?: unknown; card?: unknown; version?: unknown }>();
    const sent = attached(images, attachments);
    if ("refused" in sent) return badAttachment(c, sent.refused);
    const words = typeof text === "string" ? text.trim() : "";
    if ((!words && !count(sent)) || words.length > SAY_CHARS || (card !== undefined && !isId(card)))
      return c.json({ error: "Write your message first, at most 20,000 characters.", code: "BAD_MESSAGE" }, 400);
    const context = card ? await destination(card, version, "hint") : undefined;
    const visibleId = context?.minimized ? undefined : context?.id;
    const start = Date.now();
    if (count(sent)) await axi.converse(words, sent, visibleId);
    else await axi.say(words, visibleId);
    notifications?.sent(words, start);
    return c.json({});
  });

  app.get("/events", (c) =>
    streamSSE(c, async (stream) => {
      let talkDirty = false;
      let talking = false;
      async function sendTalk() {
        talkDirty = true;
        if (talking) return;
        talking = true;
        try {
          while (talkDirty && !stream.aborted) {
            talkDirty = false;
            const data = await drawTalk();
            await stream.writeSSE({ event: "talk", data });
          }
        } catch {
          await stream.writeSSE({ event: "closed", data: "" });
        } finally {
          talking = false;
        }
      }
      // First, so a page that outlived a restart learns the new key and code before anything else.
      await stream.writeSSE({ event: "page", data: JSON.stringify({ token, code }) });
      const write = (event: LiveEvent | "ping") => {
        if (typeof event === "object") void stream.writeSSE({ event: event.event, data: JSON.stringify(event) });
        else if (event === "talk") void sendTalk();
        else void stream.writeSSE({ event, data: "" });
      };
      const unsubscribe = live.subscribe(write);
      // A quiet line is cut by phones and routers; the ping keeps it.
      const ping = setInterval(write, 20_000, "ping");
      await new Promise<void>((resolve) => stream.onAbort(resolve));
      clearInterval(ping);
      unsubscribe();
    }),
  );

  app.onError((failure, c) => {
    const { message, code } = words(failure);
    if (c.req.method === "GET" && c.req.header("accept")?.includes("text/html"))
      return send(c, message, messagePage(message), 502);
    return c.json({ error: message, code }, code === "CARD_UNAVAILABLE" ? 409 : 502);
  });

  return { app, token, stop: () => { notifications?.stop(); live.stop(); } };
}
