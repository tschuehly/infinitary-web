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
type Tag = { id: string; stamp: string; life?: string; due?: boolean };
type Phone = Subscription & { access: string; moments: Moments; shown: Tag[] };
type State = { phones: Phone[]; pending: Cursor[] };

function switches(value: unknown): Moments | undefined {
  const { card, reply, talk } = (value ?? {}) as Partial<Moments>;
  if (typeof card === "boolean" && typeof reply === "boolean" && typeof talk === "boolean") return { card, reply, talk };
}

const unseen = (card: Card) => available(card) && !card.ended && !card.currentUpdateSeen;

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
  const looking = new Set<Card>();
  const sending = new Set<Tag>();
  function stop() {
    generation++;
    unsubscribe?.();
    unsubscribe = undefined;
    clearTimeout(withdrawal);
    withdrawal = undefined;
  }
  // Publish a subscription change only after the rename. A failed opt-out must still look enabled.
  function save(phones = state.phones, pending = state.pending) {
    const next = { phones, pending: phones.some((phone) => phone.moments.talk) ? pending : [] };
    const temp = `${path}.${randomUUID()}`;
    writeFileSync(temp, JSON.stringify(next), { mode: 0o600, flag: "wx" });
    renameSync(temp, path);
    state = next;
    if (!state.phones.length) stop();
    else if (!unsubscribe) start();
  }
  function forget(phone: Phone) {
    if (!active(phone)) return;
    save(state.phones.filter((one) => one !== phone));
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

  // A read is final for this stamp, even if a later edit is unread by the time the batch goes out.
  function markWithdrawals(cards: Card[]) {
    const open = new Map(cards.filter(unseen).map((card) => [card.id, card]));
    for (const card of looking) {
      const current = open.get(card.id);
      if (!current || current.lifecycleId !== card.lifecycleId || current.awaiting !== card.awaiting) looking.delete(card);
    }
    let changed = false;
    for (const phone of state.phones) for (const tag of phone.shown) {
      if (tag.due || (open.has(tag.id) && open.get(tag.id)?.lifecycleId === tag.life)) continue;
      tag.due = true;
      changed = true;
    }
    if (changed) save();
    scheduleWithdrawal();
  }
  function scheduleWithdrawal() {
    if (closed || withdrawal || !state.phones.some((phone) => phone.shown.some((tag) => tag.due))) return;
    withdrawal = setTimeout(() => {
      withdrawal = undefined;
      for (const phone of state.phones) void withdraw(phone).catch(failed);
    }, 10_000);
  }
  async function withdraw(phone: Phone) {
    const tags = phone.shown.filter((tag) => tag.due && !sending.has(tag));
    // Even the longest permitted card ids fit ten to a record. A late withdrawal must not close a newer reply.
    while (tags.length && active(phone)) {
      const batch = tags.splice(0, 10);
      if (await send(phone, { kind: "withdraw", tags: batch.map(({ id, stamp }) => ({ id, stamp })) }) && active(phone)) {
        phone.shown = phone.shown.filter((one) => !batch.includes(one));
        save();
      }
    }
  }

  async function announce(arrival: Card, kind: "card" | "reply", run: number) {
    const recipients = state.phones.filter((phone) => phone.moments[kind]);
    if (!recipients.length) return;
    looking.add(arrival);
    let card = arrival;
    const board = await axi.board().catch(() => undefined);
    // A revision is not another moment. Refresh its words instead of losing the original arrival.
    let notice;
    for (;;) {
      notice = await cardNotice(card, kind, board, axi);
      const current = (await axi.cards()).find((one) => one.id === card.id);
      if (run !== generation || !looking.has(arrival) || !current || !unseen(current) || current.lifecycleId !== card.lifecycleId ||
          current.awaiting !== card.awaiting) return;
      if (current.currentUpdateId === card.currentUpdateId) break;
      card = current;
    }
    const high = card.actions.length > 0 && (card.author !== "host" || card.actions.some(({ effect }) => effect?.kind === "merge"));
    await Promise.all(recipients.map(async (phone) => {
      if (!active(phone) || !phone.moments[kind]) return;
      // A watch event can arrive while the browser service is acknowledging delivery.
      const tag: Tag = { id: card.id, life: card.lifecycleId, stamp: randomUUID() };
      phone.shown.push(tag);
      sending.add(tag);
      const accepted = await send(phone, { ...notice, stamp: tag.stamp }, card.id, high);
      sending.delete(tag);
      if (closed) return;
      const recipient = state.phones.find((one) => one.shown.includes(tag));
      if (!recipient) return;
      const at = recipient.shown.indexOf(tag);
      recipient.shown = recipient.shown.filter((one, index) => accepted
        ? index >= at || one.id !== card.id || one.due || sending.has(one)
        : one !== tag);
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
    const tracked = new Set(state.pending.map(({ id }) => id));
    if (sent) {
      const round = candidates.find((one) => one.kind === "message" && one.through === "command" &&
        one.at >= sent.start && one.at <= sent.end && (one.words ?? one.you) === sent.text && !tracked.has(one.id));
      if (round) tracked.add(round.id);
      else failed();
    }
    // Only the newest ask can still get a normal answer. A card line or choice is not an ask.
    const latest = candidates.find((one) => one.kind === "message" || one.id.startsWith("a:"));
    const pending: Cursor[] = [];
    const answers = [];
    for (const round of candidates) {
      if (!tracked.has(round.id) || round.kind !== "message" || round.takenBack) continue;
      if (!round.reply || round.reply.eligibility === "queued") {
        if (round === latest) pending.push({ id: round.id, at: round.at });
      } else if (!round.reply.withdrawn) answers.push(talkNotice(round.id, round.reply.words || round.reply.text));
    }
    if (pending.length !== state.pending.length || pending[0]?.id !== state.pending[0]?.id) save(state.phones, pending);
    for (const notice of answers) for (const phone of state.phones) if (phone.moments.talk) void send(phone, notice);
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
          markWithdrawals(cards);
          for (const { card, kind } of observe(cards))
            void announce(card, kind, run).catch(failed).finally(() => looking.delete(card));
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

  const valid = state.phones.filter((phone) => phone.access && Object.values(options.access).includes(phone.access) && subscription(phone) && switches(phone.moments))
    .filter((phone, index, list) => list.findLastIndex((one) => one.access === phone.access && one.endpoint === phone.endpoint) === index);
  if (valid.length !== state.phones.length) save(valid);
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
    const target = find(c, sub?.endpoint);
    const old = data?.previous ? find(c, data.previous) : target;
    // The browser can expose its replacement before the worker finishes. An explicit enrollment
    // at that endpoint already owns the switches and keys; a late renewal only retires the old address.
    const collision = old && target && old !== target;
    const moments = data?.previous ? (collision ? target.moments : old?.moments) : switches(data?.moments);
    if (!owner || !sub || !moments || data.key !== sender.publicKey()) return c.json({ error: "Invalid phone subscription." }, 400);
    // A filter edit racing renewal or revocation must never recreate a retired endpoint.
    if (data.updateOnly && !old) return c.json({ error: "Subscription changed." }, 409);
    const phone = collision ? { ...target, shown: [...old.shown, ...target.shown] }
      : { ...sub, moments, access: owner, shown: old?.shown ?? [] };
    const others = state.phones.filter((one) => one !== old && one !== target);
    save([...others, phone]);
    // In-flight work for an unchanged endpoint must see the latest saved switches.
    if (target) state.phones[others.length] = Object.assign(target, phone);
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
