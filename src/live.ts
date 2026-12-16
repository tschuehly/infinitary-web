/** One `watch` loop shared by every open page, running only while a page listens. */
import { setTimeout as pause } from "node:timers/promises";
import type { Axi, Watched } from "./axi.ts";

/** What a page should read again: its cards, the conversation, or tasks and Activity. */
export type LiveEvent = "cards" | "thread" | "talk" | "work" | "closed" | "sync"
  | { event: "live"; taskId: string; type: string }
  | { event: "emote"; emote: string };
const SYNC: LiveEvent[] = ["cards", "thread", "talk", "work", "sync"];

type Changes = NonNullable<Watched["changes"]>;

/** `inf:event` also streams every word the crew writes; only these say a view is old. */
const TALK = /"type":"(user_turn|firstmate_reply|firstmate_state)"/;
const WORK = /"type":"(task_[a-z_]+|firstmate_note)"/;

function eventsOf(changes: Changes): LiveEvent[] {
  const events = new Set<LiveEvent>();
  const deltas = new Set<string>();
  for (const { channel, summary = "" } of changes) {
    if (channel === "inf:cards:thread") events.add("thread");
    // The board alone: no task event comes with it, yet Tasks, a record and a card head's key read it.
    else if (channel === "inf:tasks" || channel === "inf:tasks:delta") events.add("work");
    else if (channel === "inf:cards") events.add("cards");
    else if (TALK.test(summary)) events.add("talk");
    else if (channel === "inf:event") {
      if (WORK.test(summary)) events.add("work");
      // Watch truncates summaries. Only use the typed prefix as an invalidation, never forward
      // the summary itself: it can contain tool arguments, thinking or private transcript text.
      const task = /^\{"type":"(assistant_delta|tool_start|tool_end|turn_end|turn_failed|task_started|task_finished|task_event)","taskId":"([\w.:-]{1,64})"/.exec(summary);
      if (task) {
        const type = task[1]!, taskId = task[2]!;
        if (type === "assistant_delta") {
          if (deltas.has(taskId)) continue;
          deltas.add(taskId);
        } else deltas.delete(taskId);
        events.add({ event: "live", type, taskId });
      }
      const emote = /^\{"type":"firstmate_emote","emote":"(greet|celebrate|confused|fidget|nod|salute|tick)"/.exec(summary);
      if (emote) events.add({ event: "emote", emote: emote[1] === "fidget" ? "roll" : emote[1]! });
    }
  }
  return [...events];
}

export function liveFeed(axi: Axi) {
  const listeners = new Set<(event: LiveEvent) => void>();
  /** Hear every event without keeping the loop alive. */
  const taps = new Set<(event: LiveEvent) => void>();
  let running: AbortController | undefined;

  async function loop(signal: AbortSignal) {
    let cursor: Watched["cursor"];
    while (!signal.aborted) {
      let events: LiveEvent[] = [];
      let wait = 0;
      try {
        const answer = await axi.watch(cursor, signal);
        // Without a cursor, or after the app restarted, changes may have been missed.
        const missed = cursor === undefined || answer.reloaded === true;
        cursor = answer.cursor;
        events = missed ? SYNC : eventsOf(answer.changes ?? []);
        // A working crew changes something many times a second; gather it before asking again.
        if (!missed && answer.changes?.length) wait = 500;
      } catch {
        if (signal.aborted) return;
        cursor = undefined;
        events = ["closed"];
        wait = 3000;
      }
      if (signal.aborted) return;
      for (const event of events) for (const listener of [...taps, ...listeners]) listener(event);
      if (wait) await pause(wait, undefined, { signal }).catch(() => {});
    }
  }

  const stop = () => {
    running?.abort();
    running = undefined;
    // Nothing watches now, so nothing will say what changed meanwhile.
    for (const tap of taps) tap("closed");
  };

  return {
    subscribe(listener: (event: LiveEvent) => void): () => void {
      listeners.add(listener);
      if (!running) {
        running = new AbortController();
        void loop(running.signal);
      } else {
        // A reconnecting phone cannot replay events sent while another page kept the watch alive.
        for (const event of SYNC) listener(event);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stop();
      };
    },
    stop,
    /** Whether the loop runs, so changes reach `tap` listeners. */
    watching: () => running !== undefined,
    tap(listener: (event: LiveEvent) => void): () => void {
      taps.add(listener);
      return () => taps.delete(listener);
    },
  };
}
