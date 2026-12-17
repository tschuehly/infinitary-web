import { JSDOM } from "jsdom";
import type { Axi, Board, Card } from "./axi.ts";

export const available = (card: Card) =>
  (card.awaiting === undefined || card.sentBackAt !== undefined) && card.status !== "streaming";

/** A card away for its author's answer is not a new arrival when it returns. */
export function cardMoments() {
  let previous: Map<string, { waiting: boolean; life?: string }> | undefined;
  return (cards: Card[]) => {
    const moments: { card: Card; kind: "card" | "reply" }[] = [];
    const next = new Map<string, { waiting: boolean; life?: string }>();
    for (const card of cards) {
      if (card.ended) continue;
      const prior = previous?.get(card.id);
      const known = prior?.life === card.lifecycleId ? prior : undefined;
      if (!available(card)) {
        if (known) next.set(card.id, { ...known, waiting: true });
        continue;
      }
      next.set(card.id, { waiting: !!card.awaiting, life: card.lifecycleId });
      if (!previous || card.currentUpdateSeen) continue;
      if (!known) moments.push({ card, kind: "card" });
      else if (known.waiting && !card.awaiting) moments.push({ card, kind: "reply" });
    }
    previous = next;
    return moments;
  };
}

const line = (text: string) => text.replace(/[\s\x00-\x1f\x7f]+/g, " ").replace(/ ([.,;:!?])/g, "$1").trim();
function cut(text: string, limit: number) {
  if (text.length <= limit) return text;
  const room = text.slice(0, limit - 1).replace(/[\ud800-\udbff]$/, "");
  const space = room.search(/\s\S*$/);
  return `${(space > 0 ? room.slice(0, space) : room).trimEnd()}…`;
}

/** Follow the Mac's first prose block, preferring What changed over Why in a saved story. */
function gist(body: string) {
  const fragment = JSDOM.fragment(body);
  for (const node of fragment.querySelectorAll(`script,style,template,figure,svg,table,details,form,fieldset,input,select,textarea,
    button,label,img,video,audio,canvas,[data-facts],[data-followups],[data-merge-line],[data-inf-plan-parts],[data-inf-plan-steps]`)) node.remove();
  for (const br of fragment.querySelectorAll("br")) br.replaceWith(" ");
  let first = "", changed = "", underChange = false;
  function add(text: string) {
    const words = line(text);
    first ||= words;
    if (underChange) changed ||= words;
  }
  function visit(parent: ParentNode) {
    let run = "";
    for (const node of parent.childNodes) {
      if (node.nodeType === 3 || /^(A|ABBR|B|BDI|BR|CITE|CODE|EM|I|KBD|MARK|Q|S|SMALL|SPAN|STRONG|SUB|SUP|TIME|U)$/.test(node.nodeName)) {
        run += ` ${node.textContent}`;
        continue;
      }
      add(run);
      run = "";
      if (/^H[1-6]$/.test(node.nodeName)) underChange = line(node.textContent ?? "") === "What changed";
      else if (/^(P|LI|BLOCKQUOTE|DD|DT|PRE|FIGCAPTION)$/.test(node.nodeName)) add(node.textContent ?? "");
      else if (node.nodeType === 1) visit(node as Element);
      if (changed) return;
    }
    add(run);
  }
  visit(fragment);
  return changed || first;
}

export async function cardNotice(card: Card, kind: "card" | "reply", board: Board | undefined, axi: Axi) {
  const task = board?.tasks.find((task) => task.id === card.taskId);
  const project = task && board?.projects.find((one) => task.projectId ? one.id === task.projectId : one.key === task.key.replace(/-\d+$/, ""));
  const merge = card.actions.some(({ effect }) => effect?.kind === "merge" || (effect?.kind === "settle" && effect.mode === "merge"));
  const automatic = card.author === "crewmate" && !card.reviewTaskId && card.risk !== undefined && !card.actions.length;
  const ask = merge ? "Ready to merge" : automatic ? "Merges on its own" : kind === "reply" ? "Reply" :
    !card.actions.length ? "Note" : card.author === "host" ? "Attention" : "Decision";
  const title = cut(project ? `${ask} · ${line(project.name)}` : ask, 200);
  const name = line((automatic || (merge && card.risk !== undefined)) && task?.title || card.title);
  let answer: string | undefined;
  if (kind === "reply") {
    const messages = await axi.noticeThread(card.id).catch(() => []);
    const last = messages.findLastIndex((message) => message.who === "captain");
    if (last >= 0) answer = messages.slice(last + 1).findLast((message) => message.who !== "host" && !message.revision && message.text.trim())?.text;
  }
  const prose = line(answer || gist(card.body));
  return { kind, id: card.id, life: card.lifecycleId, title, body: cut(prose ? `${name}\n${prose}` : name, 600) };
}

export function talkNotice(id: string, text: string) {
  return { kind: "talk" as const, id, title: "First mate", body: cut(line(text), 600) };
}
