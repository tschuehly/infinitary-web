/** The card list and task board kept in memory, so a lookup starts no `infinitary-axi` process. */
import type { Axi } from "./axi.ts";
import type { LiveEvent } from "./live.ts";

/** One value read through `load`, kept until something says it is old. */
export function remembered<T>(load: () => Promise<T>) {
  let value: Promise<T> | undefined;
  return {
    get(): Promise<T> {
      if (value) return value;
      const reading = load();
      value = reading;
      // A failure is not kept: the next lookup asks again.
      reading.catch(() => {
        if (value === reading) value = undefined;
      });
      return reading;
    },
    /** A read already under way still answers its own askers, but is never kept. */
    forget() {
      value = undefined;
    },
  };
}

/**
 * `axi` with its two hot reads served from memory. The watch loop says when a
 * list changed and it is read again at once, so the next lookup finds it ready;
 * a press forgets the cards it changed. While nothing watches, every read goes
 * through, since nothing would say the memory is old.
 */
export function withMemory(axi: Axi, live: { watching(): boolean; tap(listener: (event: LiveEvent) => void): () => void }): Axi & { refreshCards: Axi["cards"]; forgetCards: () => void } {
  const cards = remembered(() => axi.cards());
  const list = () => live.watching() ? cards.get() : axi.cards();
  const board = remembered(() => axi.board());
  const warm = (kept: { get(): Promise<unknown>; forget(): void }) => {
    kept.forget();
    if (live.watching()) kept.get().catch(() => {});
  };
  live.tap((event) => {
    if (event === "closed") {
      cards.forget();
      board.forget();
    }
    if (event === "cards") warm(cards);
    if (event === "work") warm(board);
  });
  const changing =
    <A extends unknown[], R>(change: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      try {
        return await change(...args);
      } finally {
        warm(cards);
      }
    };
  return {
    ...axi,
    cards: list,
    // A keep through the local door can close the card or rotate its pass without a command press.
    forgetCards: cards.forget,
    // A redirect or a refused reply can send the browser Home before the watch notices a withdrawal.
    refreshCards: () => {
      cards.forget();
      return list();
    },
    board: () => (live.watching() ? board.get() : axi.board()),
    seen: changing(axi.seen),
    act: changing(axi.act),
    actWith: changing(axi.actWith),
    noteDone: changing(axi.noteDone),
    reply: changing(axi.reply),
    replyWithAttached: changing(axi.replyWithAttached),
    setAside: changing(axi.setAside),
    say: changing(axi.say),
    converse: changing(axi.converse),
  };
}
