import { type Action, type Card, isId, versionOf } from "./axi.ts";

type Field = { id: string; name: string; place?: string; replaces?: { ref: string; version: number } };
export type KeepInput = { pass: string; values: { field: string; value: string }[] };

export function isKeep(action: Action) {
  return action.effect?.kind === "host" && action.effect.op === "secrets-keep";
}

/** Infinitary's SecretKeepOffer comes only from the host effect, never from the body or a button label. */
export function secretOffer(card: Card): { pass: string; fields: Field[] } | undefined {
  if (card.author !== "host" || card.ended || !versionOf(card)) return;
  const [action, another] = card.actions.filter(isKeep);
  const arg = action?.effect?.arg;
  if (!action || another || !isId(action.id) || action.id.length > 64 || typeof arg !== "string") return;
  try {
    const { fields } = JSON.parse(arg);
    if (!Array.isArray(fields) || !fields.length) return;
    const ids = new Set<string>();
    for (const field of fields) {
      const { id, name, place, replaces } = field;
      if (typeof id !== "string" || !/^[a-z0-9-]{1,32}$/.test(id) || ids.has(id) ||
          typeof name !== "string" || !name.trim() || (place !== undefined && typeof place !== "string")) return;
      if (replaces !== undefined && (typeof replaces?.ref !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(replaces.ref) ||
          !Number.isSafeInteger(replaces.version) || replaces.version < 1)) return;
      ids.add(id);
    }
    return { pass: action.id, fields };
  } catch {
    return;
  }
}

/** Rebuild the input rather than forwarding arbitrary JSON from the browser. */
export function keepInput(card: Card, pass: unknown, values: unknown): KeepInput | undefined {
  const offer = secretOffer(card);
  if (!offer || pass !== offer.pass || !Array.isArray(values) || values.length !== offer.fields.length) return;
  const missing = new Set(offer.fields.map((one) => one.id));
  const input: KeepInput = { pass: offer.pass, values: [] };
  for (const one of values) {
    if (!missing.delete(one?.field) || typeof one.value !== "string" || !one.value.length) return;
    input.values.push({ field: one.field, value: one.value });
  }
  return input;
}
