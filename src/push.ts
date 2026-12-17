import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Axi, Card, Cursor, Round } from "./axi.ts";
import type { FailureEnv } from "./failure-log.ts";
import type { liveFeed } from "./live.ts";
import { available, cardMoments, cardNotice, talkNotice } from "./notices.ts";
import { subscription, type Subscription, webPush } from "./web-push.ts";

export type PushOptions = {
  folder: string;
  /** Changing the route's sign-in also revokes its subscriptions. */
  access: Record<string, string | undefined>;
  request?: typeof fetch;
};
type Moments = { card: boolean; reply: boolean; talk: boolean };
type Tag = { id: string; stamp: string };
type Phone = Subscription & { access: string; moments: Moments; shown: Tag[] };
type State = { phones: Phone[]; pending: Cursor[] };

function switches(value: unknown): Moments | undefined {
  const { card, reply, talk } = (value ?? {}) as Partial<Moments>;
  if (typeof card === "boolean" && typeof reply === "boolean" && typeof talk === "boolean") return { card, reply, talk };
}

const unseen = (card: Card) => available(card) && !card.ended && !card.currentUpdateSeen;
const stale = (tags: Tag[], cards: Card[]) => tags.filter(({ id }) => !cards.some((card) => card.id === id && unseen(card)));

export function pushService(app: Hono<FailureEnv>, options: PushOptions, route: (c: Context) => string,
  live: ReturnType<typeof liveFeed>, axi: Axi, log: (line: string) => void) {
  const sender = webPush(options.folder, options.request);
  const path = join(options.folder, "push.json");
  let state: State;
  try {
    state = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { phones: [], pending: [] };
  } catch {
    // JSON syntax errors quote the input, which contains private push addresses and authentication data.
    throw new Error("Cannot read notification settings in push.json");
  }
  let closed = false;
  const access = (c: Context) => options.access[route(c)];
  const active = (phone: Phone) => !closed && state.phones.includes(phone);
  const failed = () => log("failed action=push reason=unavailable");
  let unsubscribe: (() => void) | undefined;
  let withdrawal: NodeJS.Timeout | undefined;
  let generation = 0;
  let last: Card[] = [];
  function stop() {
    generation++;
    unsubscribe?.();
    unsubscribe = undefined;
    clearTimeout(withdrawal);
    withdrawal = undefined;
    last = [];
  }
  function save() {
    if (!state.phones.some((phone) => phone.moments.talk)) state.pending = [];
    const temp = `${path}.${randomUUID()}`;
    writeFileSync(temp, JSON.stringify(state), { mode: 0o600, flag: "wx" });
    renameSync(temp, path);
    if (!state.phones.length) stop();
    else if (!unsubscribe) start();
  }
  function forget(phone: Phone) {
    if (!active(phone)) return;
    state.phones.splice(state.phones.indexOf(phone), 1);
    save();
  }
  async function send(phone: Phone, data: object, topic?: string, high?: boolean) {
    try {
      const status = await sender.send(phone, data, topic, high);
      if (status === 404 || status === 410) forget(phone);
      else if (status >= 200 && status < 300) return true;
      else failed();
    } catch { failed(); }
    return false;
  }

  function scheduleWithdrawal() {
    if (withdrawal || !state.phones.some((phone) => stale(phone.shown, last).length)) return;
    withdrawal = setTimeout(() => {
      withdrawal = undefined;
      for (const phone of state.phones) void withdraw(phone).catch(failed);
    }, 10_000);
  }
  async function withdraw(phone: Phone) {
    const tags = stale(phone.shown, last);
    // Even the longest permitted card ids fit ten to a record. A late withdrawal must not close a newer reply.
    while (tags.length && active(phone)) {
      const batch = tags.splice(0, 10);
      if (await send(phone, { kind: "withdraw", tags: batch }) && active(phone)) {
        phone.shown = phone.shown.filter((one) => !batch.includes(one));
        save();
      }
    }
  }

  async function announce(card: Card, kind: "card" | "reply", run: number) {
    const recipients = state.phones.filter((phone) => phone.moments[kind]);
    if (!recipients.length) return;
    const board = await axi.board().catch(() => undefined);
    const notice = await cardNotice(card, kind, board, axi);
    // The title and thread can take separate commands. Check the latest snapshot before sending, without a hold.
    const current = (await axi.cards()).find((one) => one.id === card.id);
    if (run !== generation || !current || !unseen(current) || current.lifecycleId !== card.lifecycleId ||
        current.currentUpdateId !== card.currentUpdateId || current.awaiting !== card.awaiting) return;
    const tag = { id: card.id, stamp: randomUUID() };
    await Promise.all(recipients.map(async (phone) => {
      if (!active(phone) || !phone.moments[kind]) return;
      const high = card.actions.length > 0 && (card.author !== "host" || card.actions.some(({ effect }) => effect?.kind === "merge"));
      if (!await send(phone, { ...notice, stamp: tag.stamp }, card.id, high) || !active(phone)) return;
      phone.shown = [...phone.shown.filter((one) => one.id !== card.id), tag];
      save();
      scheduleWithdrawal();
    }));
  }

  // `say` acknowledges delivery but returns no message id. Bind only the command round with those words
  // accepted during this web submission, then follow that exact round, never the latest first mate line.
  type Sent = { text: string; start: number; end: number };
  let checking = Promise.resolve();
  function conversation(sent?: Sent) {
    const run = generation;
    checking = checking.then(async () => {
      if (run === generation && (state.pending.length || sent)) await checkRounds(run, sent);
    }).catch(failed);
  }
  async function checkRounds(run: number, sent?: Sent) {
    const since = Math.min(sent?.start ?? Infinity, ...state.pending.map((one) => one.at));
    let before: Cursor | undefined;
    const candidates: Round[] = [];
    do {
      const { rounds, more } = await axi.rounds(before);
      if (run !== generation) return;
      candidates.push(...rounds);
      const oldest = rounds.at(-1);
      if (!more || !oldest || oldest.at < since) break;
      before = { id: oldest.id, at: oldest.at };
    } while (true);
    if (sent) {
      const round = candidates.find((one) => one.kind === "message" && one.through === "command" &&
        one.at >= sent.start && one.at <= sent.end && (one.words ?? one.you) === sent.text && !state.pending.some(({ id }) => id === one.id));
      if (!round) { failed(); return; }
      state.pending.push({ id: round.id, at: round.at });
      save();
    }
    for (const pending of [...state.pending]) {
      const round = candidates.find((one) => one.id === pending.id);
      if (round?.kind === "message" && !round.takenBack && (!round.reply || round.reply.eligibility === "queued")) continue;
      state.pending.splice(state.pending.indexOf(pending), 1);
      save();
      if (round?.kind !== "message" || round.takenBack || !round.reply || round.reply.withdrawn) continue;
      const notice = talkNotice(round.id, round.reply.words || round.reply.text);
      for (const phone of state.phones) if (phone.moments.talk) void send(phone, notice);
    }
  }

  function start() {
    const observe = cardMoments();
    const run = generation;
    let dirty = false, reading = false;
    async function readCards() {
      reading = true;
      try {
        while (dirty && run === generation) {
          dirty = false;
          const cards = await axi.cards().catch(failed);
          if (run !== generation) return;
          if (!cards) continue;
          last = cards;
          for (const { card, kind } of observe(cards)) void announce(card, kind, run).catch(failed);
          scheduleWithdrawal();
        }
      } finally { reading = false; }
    }
    unsubscribe = live.subscribe((event) => {
      if (event === "talk") conversation();
      if (event !== "cards" && event !== "thread") return;
      // One watch batch often invalidates both cards and threads. Never apply overlapping snapshots out of order.
      if (dirty) return;
      dirty = true;
      if (!reading) queueMicrotask(() => void readCards().catch(failed));
    });
  }

  const valid = state.phones.filter((phone) => phone.access && Object.values(options.access).includes(phone.access) && subscription(phone) && switches(phone.moments));
  if (valid.length !== state.phones.length) { state.phones = valid; save(); }
  else if (valid.length) start();

  const small = bodyLimit({ maxSize: 8192 });
  const find = (c: Context, endpoint: unknown) => state.phones.find((phone) => phone.endpoint === endpoint && phone.access === access(c));
  app.get("/push/key", (c) => c.json({ key: sender.publicKey() }));
  app.post("/push/status", small, async (c) => {
    const phone = find(c, (await c.req.json()).endpoint);
    return c.json({ moments: phone?.moments ?? null });
  });
  app.post("/push/subscribe", small, async (c) => {
    const data = await c.req.json();
    const sub = subscription(data?.subscription);
    const owner = access(c);
    const old = find(c, data?.previous ?? sub?.endpoint);
    const moments = data?.previous ? old?.moments : switches(data?.moments);
    if (!owner || !sub || !moments || data.key !== sender.publicKey()) return c.json({ error: "Invalid phone subscription." }, 400);
    const phone = { ...sub, moments, access: owner, shown: old?.shown ?? [] };
    if (old && old.endpoint === sub.endpoint) Object.assign(old, phone);
    else if (old) state.phones[state.phones.indexOf(old)] = phone;
    else state.phones.push(phone);
    save();
    return c.json({ moments });
  });
  app.delete("/push/subscribe", small, async (c) => {
    const phone = find(c, (await c.req.json()).endpoint);
    if (phone) forget(phone);
    return c.json({});
  });
  app.post("/push/test", small, async (c) => {
    const phone = find(c, (await c.req.json()).endpoint);
    if (!phone) return c.json({ error: "Turn notifications on first." }, 404);
    const ok = await send(phone, { kind: "test", title: "Test · Infinitary Web", body: "Notifications reach this phone." });
    return ok ? c.json({}) : c.json({ error: "The push service did not accept the test." }, 502);
  });
  return {
    stop() { closed = true; stop(); },
    sent(text: string, start: number) {
      if (state.phones.some((phone) => phone.moments.talk)) conversation({ text, start, end: Date.now() });
    },
  };
}
