#!/usr/bin/env node
// Stands in for infinitary-axi, which refuses any program of a crew. Its verbs,
// answers and refusals follow Infinitary 0.8.15's src/core/axi/captainCommands.ts
// and the launcher in resources' axi-bin; inf:cards:act, inf:cards:media and
// inf:cards:typeface follow Infinitary 0.8.19's docs/contract.json. Model names
// follow that version's shared cards, tasks and modelSlots schemas.
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";

const file = process.env.STANDIN_STATE;
const argv = process.argv.slice(2);
appendFileSync(`${file}.log`, `${JSON.stringify(argv)}\n`);
const state = JSON.parse(readFileSync(file, "utf8"));
const save = () => writeFileSync(file, JSON.stringify(state));

function fail(error, code, exit = 1) {
  process.stdout.write(`error: ${JSON.stringify(error)}\ncode: ${code}\n`);
  process.exit(exit);
}
const print = (data) => process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);

if (state.closed || (file && existsSync(`${file}.closed`)))
  fail("Infinitary is not open, so infinitary-axi cannot reach it", "NO_CHANNEL");

const positional = [];
const flags = { "--answer": [] };
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === "--") {
    positional.push(...argv.slice(i + 1));
    break;
  }
  if (arg === "--json" || arg === "--string" || arg === "--full") flags[arg] = true;
  else if (arg === "--answer") flags[arg].push(argv[++i]);
  else if (arg.startsWith("--")) flags[arg] = argv[++i];
  else positional.push(arg);
}

const [noun, verb, id, extra] = positional;
const open = state.cards.find((card) => card.id === id);

/** The request's arguments from `--input`, noted with the file's mode so a test can read both. */
function input() {
  const path = flags["--input"];
  const values = JSON.parse(readFileSync(path, "utf8"));
  appendFileSync(`${file}.inputs`, `${JSON.stringify({ channel: verb, values, path, mode: statSync(path).mode & 0o777 })}\n`);
  return values;
}
const answer = (value) => print({ channel: verb, value });
const changed = () => {
  state.revision = (state.revision ?? 0) + 1;
  save();
};
const find = (cardId) => state.cards.find((card) => card.id === cardId) ?? fail(`No open card ${cardId}`, "REFUSED");

if (noun === "api" && verb === "inf:app:healthcheck") {
  answer({ ok: true, version: "0.8.15", platform: "darwin", protocolVersion: state.protocolVersion ?? "16.0.0", capabilities: [] });
} else if (noun === "watch") {
  if (flags["--after"] !== undefined) await new Promise((resolve) => setTimeout(resolve, 1000));
  const now = JSON.parse(readFileSync(file, "utf8"));
  const revision = now.revision ?? 0;
  const moved = flags["--after"] !== undefined && Number(flags["--after"]) !== revision;
  // `events` are `inf:event` summaries, the payload as a JSON string; without any, a card changed.
  // `channels` are changes on their own channel, such as `inf:tasks`, which arrive with no `inf:event` beside them.
  const changes = now.channels ? now.channels.map((channel) => ({ cursor: revision, channel })) : (now.events ?? [undefined]).map((event) =>
    event ? { cursor: revision, channel: "inf:event", summary: JSON.stringify(event).slice(0, 160) } : { cursor: revision, channel: "inf:cards" },
  );
  print({ cursor: revision, changes: moved ? changes : [] });
} else if (noun === "say") {
  if (flags["--card"]) find(flags["--card"]);
  if (state.recordConversation) {
    state.rounds.unshift({ kind: "message", through: "command", id: `a:${state.rounds.length + 1}`, at: Date.now(), you: verb, reply: null });
    state.events = [{ type: "user_turn" }];
  }
  changed();
  print({ sent: "yes", to: "your first mate" });
} else if (noun === "api" && verb === "inf:converse") {
  const [message] = input();
  if (message.visibleCardId) find(message.visibleCardId);
  answer({ ok: true });
} else if (noun === "api" && verb === "inf:cards:reply") {
  find(input()[0]);
  changed();
  answer({ ok: true });
} else if (noun === "api" && verb === "inf:cards:minimize") {
  const [cardId, minimized] = input();
  find(cardId).minimized = minimized;
  changed();
  answer({ ok: true });
} else if (noun === "api" && verb === "inf:cards:note-done") {
  const [cardId, submission] = input();
  const card = find(cardId);
  if (submission.offerId !== card.offerId || submission.lifecycleId !== card.lifecycleId)
    fail("This card changed since you read it.", "REFUSED");
  state.cards = state.cards.filter((one) => one !== card);
  changed();
  answer({ ok: true });
} else if (noun === "api" && verb === "inf:conversation:state") {
  answer({ busy: state.busy === true });
} else if (noun === "api" && verb === "inf:conversation:last-turn") {
  answer(state.lastTurn ?? null);
} else if (noun === "api" && verb === "inf:conversation:thread") {
  const [{ limit, before }] = input();
  const older = (state.rounds ?? []).filter((round) => !before || round.at < before.at);
  answer({ rounds: older.slice(0, limit), more: older.length > limit });
} else if (noun === "api" && verb === "inf:feed:recent") {
  answer(state.feed ?? []);
} else if (noun === "api" && verb === "inf:quota:snapshot") {
  answer(state.quota ?? null);
} else if (noun === "api" && verb === "inf:models:slots") {
  answer(state.slots ?? { models: [], byName: [] });
} else if (noun === "api" && verb === "inf:tasks:board") {
  // The Mac can report a sighting between a notification's first snapshot and its send-time read.
  if (state.seenDuringLookup) {
    find(state.seenDuringLookup).currentUpdateSeen = true;
    delete state.seenDuringLookup;
    save();
  }
  answer(state.board ?? { projects: [], tasks: [] });
} else if (noun === "api" && verb === "inf:tasks:crewmate:live") {
  answer(state.live?.[id] ?? { taskId: id, text: "", since: null });
} else if (noun === "api" && verb === "inf:cards:seen-update") {
  const [cardId, lifecycle, update] = input();
  const card = find(cardId);
  if (card.lifecycleId === lifecycle && card.currentUpdateId === update && !card.currentUpdateSeen) {
    card.currentUpdateSeen = true;
    changed();
  }
  answer({ ok: true });
} else if (noun === "api" && verb === "inf:tasks:detail") {
  answer(state.details?.[id] ?? { id, key: state.board.tasks.find((task) => task.id === id)?.key, cards: [], events: [] });
} else if (noun === "task" && verb === "list") {
  const tasks = state.tasks ?? [];
  print({ tasks: tasks.map(({ key, title, lane, activity, status }) => ({ key, title, lane, activity, status })), count: `${tasks.length} of ${tasks.length}` });
} else if (noun === "task" && verb === "show") {
  print(state.tasks?.find((task) => task.key === id) ?? fail(`No task ${id}`, "REFUSED"));
} else if (noun === "api" && verb === "inf:cards:list") {
  print({ channel: verb, value: state.cards });
} else if (noun === "api" && verb === "inf:cards:file") {
  // Protocol 16 reads by card and file id, with a numeric offset (not --string).
  const [cardId, fileId, offset] = positional.slice(2).map((arg) => flags["--string"] ? arg : JSON.parse(arg));
  const cards = [...state.cards, ...Object.values(state.details ?? {}).flatMap((detail) => detail.cards)];
  const entry = cards.find((card) => card.id === cardId)?.files?.find((one) => one.id === fileId);
  if (!entry || !Number.isSafeInteger(offset) || offset < 0 || !state.filePaths?.[fileId]) fail("No file piece.", "REFUSED");
  const bytes = readFileSync(state.filePaths[fileId]);
  if (bytes.length !== entry.bytes) fail("The kept copy changed.", "REFUSED");
  answer({ name: entry.name, bytes: entry.bytes, sha256: entry.sha256, offset,
    data: bytes.subarray(offset, offset + 1024 * 1024).toString("base64") });
} else if (noun === "api" && verb === "inf:cards:media") {
  // A piece of at most 1,048,576 bytes of a minted recording, and the whole file's size.
  const [name, offset, length] = positional.slice(2).map((arg) => JSON.parse(arg));
  const entry = state.media?.[name];
  if (!entry || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0 || length > 1024 * 1024)
    fail("No card recording has that name.", "REFUSED");
  const bytes = readFileSync(entry.path);
  answer({ contentType: entry.contentType, size: bytes.length, data: bytes.subarray(offset, offset + length).toString("base64") });
} else if (noun === "api" && verb === "inf:cards:typeface") {
  const typeface = state.typefaces?.[id];
  if (!typeface) fail("No card typeface has that name.", "REFUSED");
  answer(typeface);
} else if (noun === "api" && verb === "inf:cards:act") {
  // [card, action, "chrome", { answers } | null, submission]: a stale offer is answered as a refusal, as the core does.
  const [cardId, action, source, value, submission] = input();
  const card = find(cardId);
  const button = card.actions.find((one) => one.id === action);
  if (!button || source !== "chrome") fail(`Card ${cardId} has no button ${action}`, "VALIDATION_ERROR", 2);
  if (submission?.offerId !== card.offerId || submission?.lifecycleId !== card.lifecycleId) {
    answer({ refusal: "This card changed since you read it." });
    process.exit(0);
  }
  state.cards = state.cards.filter((one) => one !== card);
  changed();
  answer(button.effect?.target ? { effect: { kind: "open", target: button.effect.target } } : {});
} else if (noun === "api" && verb === "inf:cards:picture") {
  const picture = state.pictures?.[id];
  if (!picture) fail("No card picture has that name.", "REFUSED");
  print({ channel: verb, value: picture });
} else if (noun === "api" && verb === "inf:cards:thread") {
  answer({ messages: state.threads?.[id] ?? [] });
} else if (noun === "card" && verb === "thread") {
  const replies = state.threads?.[id] ?? [];
  print({ replies, count: `${replies.length} of ${replies.length}` });
} else if (noun === "card" && verb === "act") {
  if (!open) fail(`No open card ${id}`, "REFUSED");
  const button = open.actions.find((action) => action.id === extra);
  if (!button) fail(`Card ${id} has no button ${extra}`, "VALIDATION_ERROR", 2);
  if (flags["--version"] !== `${open.offerId}/${open.lifecycleId}`)
    fail("This card changed since you read it.", "REFUSED");
  state.cards = state.cards.filter((card) => card !== open);
  state.revision = (state.revision ?? 0) + 1;
  save();
  print({ card: id, pressed: button.label });
} else if (noun === "card" && verb === "reply") {
  if (!open) fail(`No open card ${id}`, "REFUSED");
  state.threads ??= {};
  (state.threads[id] ??= []).push({ who: "captain", at: new Date().toISOString(), text: extra });
  state.revision = (state.revision ?? 0) + 1;
  save();
  print({ card: id, replied: "yes", thread: `${state.threads[id].length} replies` });
} else fail(`Unknown command ${argv.join(" ")}`, "VALIDATION_ERROR", 2);
