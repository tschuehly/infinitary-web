import { type Card, type Reply, type Round, type LastTurn, type TaskLine, type FeedLine, type TaskRecord, type Quota, versionOf } from "./axi.ts";
import type { AdminRequest } from "./admin.ts";
import { cleanBody } from "./clean.ts";
import { isFramed } from "./frame.ts";
import { isKeep, isSecretApproval, SECRET_APPROVAL_NOTICE, secretOffer } from "./secrets.ts";
import { cardDownloads, type Download, downloadId } from "./downloads.ts";

export function escape(text: string): string {
  return text.replace(/[&<>"']/g, (one) => `&#${one.charCodeAt(0)};`);
}

export function page(title: string, token: string, content: string, code = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content, viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<meta name="theme-color" content="#05070d" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="#eef1f7" media="(prefers-color-scheme: light)">
<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">
<link rel="apple-touch-icon" href="/icons/180.png">
<meta name="axr-token" content="${token}">
<meta name="axr-code" content="${code}">
<title>${escape(title)}</title>
<link rel="stylesheet" href="/app.css">
<script src="/theme.js"></script>
<script src="/htmx.js" defer></script>
<script src="/lanes.js" defer></script>
<script src="/mate.js" defer></script>
<script src="/app.js" defer></script>
</head>
<body>
${content}
</body>
</html>`;
}

/** After Lucide, Infinitary's icon set; its notice is in public/vendor. */
const ICONS = {
  home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .7-1.5l7-6a2 2 0 0 1 2.6 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  tasks: '<path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>',
  admin: '<path d="M20 13c0 5-3.5 7.5-7.7 8.97a1 1 0 0 1-.6-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  usage: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
  activity: '<path d="M22 12h-2.5a2 2 0 0 0-1.9 1.5l-2.4 8.4a.25.25 0 0 1-.5 0L9.2 2.2a.25.25 0 0 0-.5 0l-2.4 8.4A2 2 0 0 1 4.5 12H2"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  attach: '<path d="m21.4 11-9.2 9.2a6 6 0 0 1-8.5-8.5l8.6-8.6a4 4 0 0 1 5.7 5.7l-8.6 8.6a2 2 0 0 1-2.8-2.8l8.5-8.5"/>',
  send: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  minus: '<path d="M5 12h14"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  previous: '<path d="m16.5 3-9 9 9 9"/>',
  next: '<path d="m7.5 3 9 9-9 9"/>',
  theme: '<circle cx="12" cy="12" r="9.5"/><path fill="currentColor" stroke="none" d="M12 2.5a9.5 9.5 0 0 0 0 19Z"/>',
  chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  // panel-right-open: the chevron points into the card, where the thread goes.
  hide: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/><path d="m11 15-3-3 3-3"/>',
  // panel-right-close: the chevron points toward where the thread opens.
  show: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/><path d="m8 9 3 3-3 3"/>',
  more: '<circle cx="5" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="19" cy="12" r="1.4" fill="currentColor"/>',
};

export function icon(name: keyof typeof ICONS): string {
  return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
}

/** The message box's shape, which a card's reply row shares. */
function capsule(id: string, label: string, placeholder: string, attachAfterField = false): string {
  const attach = `<button type="button" class="round attach" aria-label="Attach photos or files">${icon("attach")}</button>
<input type="file" multiple hidden>`;
  const field = `<textarea rows="1" maxlength="20000" aria-label="${label}" placeholder="${placeholder}"></textarea>`;
  return `<div class="capsule" ${id}>
<div class="chips" hidden></div>
<div class="line">
${attachAfterField ? `${field}\n${attach}` : `${attach}\n${field}`}
<button type="button" class="round send" aria-label="Send">${icon("send")}</button>
</div>
</div>`;
}

/** Who wrote a thread's line, in the Mac thread's short words. */
const WHO: Record<string, string> = { captain: "you", crewmate: "crew", firstmate: "mate", host: "app" };
const whoOf = (who: string) => WHO[who] ?? who;
/** The Mac's clock; the page redraws it in the device's own time zone. */
const clockOf = (at: string) => new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const countOf = (count: number) => `${count} message${count === 1 ? "" : "s"}`;

/**
 * The thread's latest line at the card's foot, which opens the thread again, and its messages, as the Mac
 * draws them (who, words, time). The page swaps both in when the thread changes.
 */
function threadParts(replies: Reply[], updateId?: string): { cue: string; list: string } {
  const last = replies.at(-1);
  const cue = last
    ? `<button type="button" class="thread-cue" data-thread-cue aria-label="Show thread, ${countOf(replies.length)}"><span class="who" data-who="${escape(last.who)}">${escape(whoOf(last.who))}</span><span class="said">${escape(last.text)}</span><span class="count">${countOf(replies.length)}</span>${icon("show")}</button>`
    : '<button type="button" class="thread-cue" data-thread-cue hidden></button>';
  const rows = replies
    .map(
      (reply) =>
        `<div class="msg" data-who="${escape(reply.who)}"><span class="who">${escape(whoOf(reply.who))}</span><p>${escape(reply.text)} <time datetime="${escape(reply.at)}">${escape(clockOf(reply.at))}</time></p></div>`,
    )
    .join("");
  return { cue, list: `<div class="thread-list" tabindex="-1" data-update="${escape(updateId ?? "")}">${rows}</div>` };
}
export function threadFragment(replies: Reply[], updateId?: string): string {
  const { cue, list } = threadParts(replies, updateId);
  return cue + list;
}

/**
 * The Mac's thread column (CardThread): a THREAD head with Collapse thread, and the messages. The reply
 * field and the choices are the card's own; while the thread shows they sit at its foot.
 */
function threadColumn(replies: Reply[], updateId?: string): { cue: string; column: string } {
  const { cue, list } = threadParts(replies, updateId);
  return {
    cue,
    column: `<aside class="thread" aria-label="Thread">
<header class="thread-head"><span class="label">Thread</span><button type="button" class="thread-collapse" data-thread-collapse aria-label="Collapse thread" aria-keyshortcuts="Meta+Backslash Control+Backslash" title="Collapse thread">${icon("hide")}</button><button type="button" class="thread-done" data-thread-collapse>Card</button></header>
${list}
<div class="work-line" role="status" hidden></div>
<div class="live-words" hidden></div>
</aside>`,
  };
}

function downloads(owner: string, files: Download[]): string {
  if (!files.length) return "";
  const size = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `<div class="downloads">${files.map((file) => {
    const name = escape(file.name);
    const extra = file.kind === "image" ? "" : `<small>${size(file.bytes)}</small>`;
    return `<div class="download-row"><span>${name}${extra}</span><a href="/downloads/${owner}/${downloadId(file)}" download="${name}" aria-label="Download ${name}">${icon("download")}Download</a></div>`;
  }).join("")}</div>`;
}

function steps(card: Card): string {
  if (!card.requiredActions?.length) return "";
  return `<section class="steps"><h2>Steps only you can do</h2><ul>${card.requiredActions
    .map(
      (step) =>
        `<li>${escape(step.title)}<ul>${(step.instructions ?? []).map((one) => `<li>${escape(one)}</li>`).join("")}</ul></li>`,
    )
    .join("")}</ul></section>`;
}

function secretFields({ fields }: NonNullable<ReturnType<typeof secretOffer>>): string {
  // Unnamed controls outside the form: neither a card answer nor its frame can collect a value.
  const inputs = fields.map(({ id, name, place, replaces }, index) => {
    const where = place ? ` · ${escape(place)}` : "";
    const replacement = replaces ? ` · replaces version ${replaces.version}` : "";
    return `<label class="field"><code>${escape(name)}</code>${where}${replacement}
<input type="password" data-axr-secret="${escape(id)}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="${index === fields.length - 1 ? "done" : "next"}" required></label>`;
  });
  return `<div class="secret-fields" data-axr-secrets>${inputs.join("\n")}
<p>Save directly to Secrets on the Mac. Don’t put values in a reply.</p></div>`;
}

/** The Mac's footer order: quiet choices first, then the others, the default last. */
function footer(card: Card, pass?: string): string {
  const actions = card.actions.filter((action) => !isSecretApproval(card.id, action.id));
  const quiet = actions.filter((action) => action.variant === "ghost");
  const rest = actions.filter((action) => action.variant !== "ghost");
  const buttons = [...quiet, ...rest.filter((one) => !one.default), ...rest.filter((one) => one.default)].map(
    (action) => {
      const kind = action.danger || action.variant === "danger" ? " danger" : action.default ? " primary" : "";
      // A card's own script may point at a button, never at one that opens or changes something outside the card.
      const effect = action.effect?.kind ? ` data-axr-effect="${escape(action.effect.kind)}"` : "";
      if (isKeep(action) && action.id !== pass) return "";
      const target = isKeep(action) ? "data-axr-keep" : "data-axr-act";
      return `<button type="button" class="choice${kind}${action.declines ? " declines" : ""}" ${target}="${escape(action.id)}"${action.default ? " data-axr-default" : ""}${effect}>${escape(action.label)}</button>`;
    },
  );
  if (!card.actions.length && card.noteDone)
    buttons.push(`<button type="button" class="choice primary" data-axr-done>${escape(card.noteDone.label)}</button>`);
  return `<footer class="actions">
${actions.length < card.actions.length ? `<p class="note">${escape(SECRET_APPROVAL_NOTICE)}</p>` : ""}
<span class="stepper" hidden><button type="button" data-axr-step="-1" aria-label="Previous question">${icon("left")}</button><span></span><button type="button" data-axr-step="1" aria-label="Next question">${icon("right")}</button></span>
${buttons.join("\n")}</footer>`;
}

/** The chip is derived from what the card is, as the app derives it. */
export function kindOf(card: Card): "ended" | "note" | "attention" | "decision" {
  return card.ended ? "ended" : !card.actions.length ? "note" : card.author === "host" ? "attention" : "decision";
}

/**
 * A body that runs its own code is drawn by the frame route (src/frame.ts). The page makes the frame
 * itself (public/app.js startFrame), so its address carries the device's theme and text size.
 */
function body(card: Card, files: string): string {
  if (!isFramed(card.body)) return `<form class="body" autocomplete="off" hx-ignore>${files}${cleanBody(card.body, card.id)}</form>`;
  const address = `/cards/${encodeURIComponent(card.id)}/frame?v=${encodeURIComponent(versionOf(card))}`;
  return `<form class="body framed" autocomplete="off" hx-ignore data-axr-frame="${escape(address)}">${files}</form>`;
}

/** The card: its face (head, title, body, the thread's latest line), the thread column, the reply capsule and footer. */
export function cardFragment(card: Card, taskKey: string | undefined, replies: Reply[]): string {
  const kind = card.actions.some((action) => action.effect?.kind === "merge") ? "Merge" : kindOf(card)[0]!.toUpperCase() + kindOf(card).slice(1);
  const meta = card.meta === "firstmate" ? "first mate" : (card.meta ?? "");
  const byline = card.model
    ? `<span class="byline"><span class="model">${escape(card.model)}</span>${meta ? `<span class="meta">${escape(meta)}</span>` : ""}</span>`
    : `<span class="meta">${escape(meta)}</span>`;
  const files = cardDownloads(card);
  const pictured = new Set(files.filter((file) => file.kind === "image").map((image) => image.digest));
  const attachments = files.filter((file) => file.kind === "file" && !pictured.has(file.digest));
  const owner = `card/${encodeURIComponent(card.id)}`;
  const notes = [
    card.ended?.line ?? "",
    card.attachment ? "This card opens a browser: use Infinitary for it." : "",
    card.actions.some((action) => action.effect?.kind === "merge")
      ? "Checks and holds of this merge show only in Infinitary."
      : "",
  ].filter(Boolean);
  const width = card.width === "regular" || card.width === "full" ? card.width : "wide";
  const { cue, column } = threadColumn(replies, card.currentUpdateId);
  const offer = secretOffer(card);
  // rest: beside the card on a wide window, behind its latest line on a phone; the page sets open or closed.
  return `<article class="card" data-width="${width}" data-thread="${replies.length ? "rest" : "none"}" data-axr-id="${escape(card.id)}" data-axr-version="${escape(versionOf(card))}">
<div class="face">
<div class="thread-pin"><button type="button" class="thread-open" data-thread-cue aria-label="Show thread, ${countOf(replies.length)}">${icon("chat")}<span class="n">${replies.length}</span></button></div>
<header class="head">
<span class="chip" data-kind="${kind.toLowerCase()}">${kind}</span>
${taskKey ? `<span class="key">${escape(taskKey)}</span>` : ""}
${byline}
<span class="pin-room"></span>
${card.ended ? "" : `<button type="button" class="minus" data-axr-aside aria-label="Put aside">${icon("minus")}</button>`}
</header>
<h1>${escape(card.title)}</h1>
${notes.map((note) => `<p class="note">${escape(note)}</p>`).join("")}
${body(card, downloads(owner, attachments))}
${offer ? secretFields(offer) : ""}
${steps(card)}
<button type="button" class="work-cue" data-thread-cue hidden></button>
${cue}
</div>
${column}
${card.replies === false || card.ended ? "" : capsule("data-axr-reply", "Reply to this card", "anything to add?")}
${footer(card, offer?.pass)}
</article>`;
}

export function talkFragment(turn: LastTurn | null | undefined, busy: boolean): string {
  const rounds = [turn?.previous, turn].filter((round): round is NonNullable<typeof round> => Boolean(round));
  const draw = (round: NonNullable<typeof turn>, index: number) => {
    const working = index === rounds.length - 1 && busy;
    const you = `<span class="you"><span>${escape((round.words ?? round.you) || "Attachment")}</span></span>`;
    const text = round.reply?.text ?? (working ? "Working…" : "");
    const answer = text ? `<span class="mate${round.reply?.problem ? " problem" : ""}"><svg viewBox="0 0 24 24" class="icon mark${working ? " hot" : ""}" aria-hidden="true"><path d="M12 2.5 20.5 7.3v9.4L12 21.5 3.5 16.7V7.3z"></path><circle cx="12" cy="12" r="3.2"></circle></svg><span class="text${round.reply ? "" : " quiet"}">${escape(text)}</span></span>` : "";
    return { you, answer, id: round.askId };
  };
  const lines = rounds.map(draw);
  const latest = lines.at(-1);
  return `<button type="button" id="axr-talk-open" aria-label="Open the conversation" aria-describedby="axr-talk-preview"><span id="axr-talk-preview">${latest?.answer || latest?.you || ""}</span><span id="axr-talk-rounds" hidden>${lines.map((line, index) => `<span class="talk-round${index === lines.length - 1 ? "" : " old"}"${line.id ? ` data-talk-id="${escape(line.id)}"` : ""}>${line.you}${line.answer}</span>`).join("")}</span></button><span hidden data-talk-count="${rounds.length}" data-talk-reply="${escape(turn?.reply?.text ?? "")}" data-talk-busy="${busy}"></span>`;
}

export function tasksFragment(tasks: (TaskLine & { project: string; model?: string })[]): string {
  const lanes = [["waiting", "Waiting on you"], ["working", "Working"], ["queued", "Queued"], ["backlog", "Backlog"], ["done", "Done"]];
  const groups = lanes.map(([lane, label]) => {
    const rows = tasks.filter((task) => task.lane === lane);
    if (!rows.length) return "";
    const folded = lane === "backlog" || lane === "done";
    const tag = folded ? "details" : "section";
    const heading = folded ? "summary" : "h2";
    return `<${tag} class="group" id="axr-lane-${lane}"><${heading}>${label} · ${rows.length}</${heading}>${rows.map((task) => `<button type="button" class="task ${lane}" data-task="${escape(task.key)}"><i></i><span class="key">${escape(task.key)}</span><span>${escape(task.title)}</span><span class="project">${escape([task.project, task.model].filter(Boolean).join(" · "))}</span></button>`).join("")}</${tag}>`;
  }).join("");
  return groups || '<p class="empty">No tasks yet</p>';
}

function elapsed(at: number): string {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60_000));
  return minutes < 1 ? "now" : minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
}
export function activityFragment(lines: FeedLine[]): string {
  return lines.map((line) => `<div class="event ${escape(line.kind)}"><i></i><span>${line.taskKey ? `<span class="key">${escape(line.taskKey)}</span>` : ""}${escape(line.text)}</span><span class="age">${elapsed(line.at)}</span></div>`).join("") || '<p class="empty">No activity yet</p>';
}
/** Allowance left per account, read only; names come from `panelAccountLabel`, never a sign-in email. */
export function usageFragment(quota: Quota): string {
  if (!quota?.providers.length) return '<p class="empty">No usage is reported yet</p>';
  return quota.providers
    .map((one) => {
      const name = [one.label, one.panelAccountLabel, one.plan].filter(Boolean).map((part) => escape(String(part))).join(" · ");
      const windows = one.windows
        .map((window) => {
          const left = window.percentRemaining === undefined ? undefined : Math.max(0, Math.min(100, Math.round(window.percentRemaining)));
          const reset = window.resetText ?? (window.resetsAtMs ? new Date(window.resetsAtMs).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : "");
          const level = left === undefined ? "" : left <= 10 ? " danger" : left <= 30 ? " warn" : "";
          return `<div class="usage-window"><span>${escape(window.label)}</span><b>${left === undefined ? "?" : `${left}% left`}</b>${left === undefined ? "" : `<i class="meter${level}"><u style="width:${left}%"></u></i>`}<small>${reset ? `Resets ${escape(reset)}` : ""}</small></div>`;
        })
        .join("");
      const credits = one.credits;
      const money = credits?.unlimited ? "Credits: unlimited" : credits?.balance ? `Credits: ${escape(credits.balance)} left` : credits?.usedPercent !== undefined ? `Credits: ${Math.round(credits.usedPercent)}% of the monthly limit used` : "";
      const note = one.status !== "ok" ? one.detail ?? one.status.replace("_", " ") : one.stale ? "Last reading is old" : "";
      return `<article class="usage"><h3>${name}</h3>${windows}${money ? `<p class="usage-note">${money}</p>` : ""}${note ? `<p class="usage-note warn">${escape(note)}</p>` : ""}</article>`;
    })
    .join("");
}
export type AdminView = {
  /** Where the page is opened from: only the Cloudflare address may decide. */
  via: string | undefined;
  /** When the browser's Access sign-in happened (epoch seconds); absent counts as too old. */
  signedInAt: number | undefined;
  now: number;
  /** The service refuses a token older than this. */
  maxAge: number;
};

/** Seconds of the service's token limit kept for reading and pressing; a sign-in older than the rest is asked again. */
const PRESS_SECONDS = 30;

export function adminFragment(requests: AdminRequest[] | undefined, view: AdminView): string {
  if (!requests) return '<p class="empty">The admin service on the Mac is not reachable</p>';
  if (!requests.length) return '<p class="empty">No admin requests wait for approval</p>';
  const deciding = view.via === "cloudflare" && requests.some((one) => !one.approveUrl);
  const age = view.signedInAt === undefined ? Infinity : Math.max(0, view.now - view.signedInAt);
  const fresh = age <= view.maxAge - PRESS_SECONDS;
  const left = Math.round(view.maxAge - age);
  const notes: string[] = [];
  if (view.via !== "cloudflare" && requests.some((one) => !one.approveUrl))
    notes.push('<p class="admin-note">Read-only here. Open this page on the Cloudflare address to approve.</p>');
  if (deciding)
    notes.push(
      fresh
        ? `<p class="admin-note">Signed in ${Math.round(age)} s ago: approve within ${left} s, or sign in again.</p>`
        : `<p class="admin-note warn"><b>Your sign-in is too old to approve.</b> <a href="/cdn-cgi/access/logout">Sign in again</a>, then open Admin again.</p>`,
    );
  const rows = requests.map((one) => {
    const command = one.argv.join(" ");
    const facts = [["Folder", one.cwd], ["Reason", one.reason], ["Task", one.task]]
      .filter(([, value]) => value)
      .map(([name, value]) => `<dt>${name}</dt><dd>${escape(value!)}</dd>`)
      .join("");
    let action = "";
    if (one.approveUrl)
      action = `<a class="choice primary" href="${escape(one.approveUrl)}" target="_blank" rel="noopener">Open the approval page</a>`;
    else if (view.via === "cloudflare") {
      const attrs = `data-admin-id="${escape(one.id)}" data-digest="${escape(one.digest)}"${fresh ? "" : " disabled"}`;
      action = `<button type="button" class="choice primary" data-admin="approve" ${attrs}>Approve</button><button type="button" class="choice" data-admin="refuse" ${attrs}>Refuse</button>`;
    }
    return `<article class="admin-request" id="axr-admin-${escape(one.id)}"><code class="command">${escape(command)}</code><dl>${facts}<dt>Asked</dt><dd>${elapsed(one.requestedAt)}</dd></dl>${action ? `<footer class="actions">${action}</footer>` : ""}</article>`;
  });
  return notes.join("") + rows.join("");
}

export function recordFragment(task: TaskRecord, files: Download[], model?: string | null): string {
  const facts = [["Status", task.activity || task.status], ["Model", model], ["Goal", task.goal], ["Outcome", task.outcome], ["Waits for", task.blocked_by?.join(", ")]];
  const list = downloads(`task/${encodeURIComponent(task.key)}`, files);
  return `<div class="record"><span class="key">${escape(task.key)}</span><h3>${escape(task.title)}</h3><dl>${facts.filter(([, value]) => value).map(([name, value]) => `<dt>${escape(name!)}</dt><dd>${escape(value!)}</dd>`).join("")}${list ? `<dt>Files</dt><dd>${list}</dd>` : ""}</dl></div>`;
}

export function pagerFragment(at: number, count: number, aside: number, unread: number, ahead: number): string {
  const previousDot = ahead >= 0 && ahead < at;
  const dot = `<i class="dot"${ahead < 0 ? " hidden" : ""}></i>`;
  return `<button type="button" data-page="-1" aria-label="Previous card"${count < 2 ? " hidden" : ""}${at <= 0 ? " disabled" : ""}>${icon("left")}${ahead >= 0 && previousDot ? dot : ""}</button><span class="count">${count > 1 && at >= 0 ? `${at + 1} of ${count}` : ""}</span><button type="button" data-page="1" aria-label="Next card"${count < 2 ? " hidden" : ""}${at >= count - 1 ? " disabled" : ""}>${icon("right")}${!previousDot ? dot : ""}</button><button type="button" class="badge"${unread ? "" : " hidden"}>${unread} new</button><button type="button" class="aside"${aside ? "" : " hidden"}>${aside} aside</button>`;
}

export function conversationFragment(rounds: Round[], waiting: Row[], cardsOnly: boolean, more: boolean): string {
  const ordered = rounds.toSorted((a, b) => b.at - a.at);
  const bubble = (words: string) => `<div class="you"><span>${escape(words || "Attachment")}</span></div>`;
  const tile = (card: { title: string; presentation: string; taskKey?: string }) => `<div class="tile"><span class="chip">${escape(card.presentation)}</span><span class="title">${escape(card.title)}</span><span class="key">${escape(card.taskKey ?? "")}</span></div>`;
  const answer = (text: string, problem = false) => `<div class="mate${problem ? " problem" : ""}"><svg viewBox="0 0 24 24" class="icon mark" aria-hidden="true"><path d="M12 2.5 20.5 7.3v9.4L12 21.5 3.5 16.7V7.3z"></path><circle cx="12" cy="12" r="3.2"></circle></svg><span class="text">${escape(text)}</span></div>`;
  let body: string;
  if (cardsOnly) {
    const seen = new Set(waiting.map((card) => card.id));
    const list = waiting.map((card) => `<button type="button" class="tile" data-open-card="${escape(card.id)}"><span class="title">${escape(card.title)}</span><span class="age">${elapsed(card.at)}</span></button>`).join("");
    const answered = ordered.flatMap((round) => {
      if (round.kind === "message" || seen.has(round.card.id)) return [];
      seen.add(round.card.id);
      const words = round.kind === "choice" ? `You chose “${round.label}”` : `You replied “${round.you}”`;
      return [`${tile(round.card)}<p class="answered">${escape(words)} · ${escape(new Date(round.at).toLocaleString())}</p>`];
    }).reverse().join("");
    body = `<div class="group"><h2>Waiting on you · ${waiting.length}</h2></div>${list}${answered ? `<div class="group"><h2>Answered</h2></div>${answered}` : ""}`;
  } else {
    let lastDay = "";
    let lastTime = "";
    body = ordered.toReversed().map((round) => {
      const date = new Date(round.at);
      const today = new Date();
      const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
      const day = date.toDateString() === today.toDateString() ? "Today" : date.toDateString() === yesterday.toDateString() ? "Yesterday" : date.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
      const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      const dayLabel = day !== lastDay ? `<div class="day">${escape(day)}</div>` : "";
      const timeLabel = time !== lastTime ? `<div class="time">${escape(time)}</div>` : "";
      lastDay = day;
      lastTime = time;
      let content = "";
      if (round.kind === "message") content = bubble(round.words ?? round.you) + (round.reply ? answer(round.reply.words ?? round.reply.text, round.reply.problem) : "");
      else if (round.kind === "choice") content = tile(round.card) + bubble(`Chose “${round.label}”`);
      else content = tile(round.card) + bubble(round.words ?? round.you) + (round.answer ? answer(round.answer.text) : "") + (round.reply ? answer(round.reply.words ?? round.reply.text, round.reply.problem) : "");
      return `${dayLabel}<div class="round-block" id="axr-round-${escape(round.id)}">${timeLabel}${content}</div>`;
    }).join("") || '<p class="empty">Nothing said yet.</p>';
  }
  const oldest = ordered.at(-1);
  return `${body}<span hidden data-cv-more="${more}" data-cv-at="${oldest?.at ?? ""}" data-cv-id="${escape(oldest?.id ?? "")}"></span>`;
}

type Row = { id: string; version: string; title: string; at: number; kind?: string; taskKey?: string };
type Stage = { cards: Row[]; aside: Row[] };

function alerts() {
  const toggle = (id: string, label: string, hint: string) => `<label><span>${label}<small>${hint}</small></span><input type="checkbox" role="switch" id="axr-push-${id}" aria-label="${label}"${id === "master" ? "" : " checked disabled"}></label>`;
  return `<dialog id="axr-notifications" aria-labelledby="axr-push-title">
<div class="sheet-head"><h2 id="axr-push-title">Notifications on this phone</h2><button type="button" class="choice" data-close>Done</button></div>
<div class="notification-options">
<p>Get alerts right away when the page is in the background or closed. Card and reply text can appear on your lock screen.</p>
${toggle("master", "Buzz this phone", "Only for this browser and address")}
<fieldset disabled><legend>Notify me about</legend>
${toggle("card", "New cards", "Decisions, finished work and notes")}
${toggle("reply", "Answers to my replies", "A crewmate answers under a card")}
${toggle("talk", "First mate’s answers", "Replies to messages sent from the web app")}
<button type="button" class="choice" id="axr-push-test">Send a test</button></fieldset>
<p id="axr-push-state" role="status">Off</p></div></dialog>`;
}

export function homePage(stage: Stage | undefined, card: string, push = false): string {
  const tab = (name: "home" | "tasks" | "activity" | "usage" | "admin", label: string) =>
    `<button type="button" role="tab" data-tab="${name}" aria-label="${label}" aria-selected="${name === "home"}">${icon(name)}${name === "admin" ? '<b class="badge" id="axr-admin-count" hidden></b>' : ""}</button>`;
  return `<div id="axr" data-stage="${escape(JSON.stringify(stage ?? null))}">
<nav class="bar" id="axr-bar"><div class="barrow">
<button type="button" class="deck-home" data-deck-home aria-label="Home" hidden>${icon("home")}</button>
<div id="axr-pager" class="pager" hidden>
<button type="button" data-page="-1" aria-label="Previous card">${icon("previous")}</button>
<button type="button" class="count" id="axr-list-switch" aria-label="Show all cards as a list"></button>
<button type="button" data-page="1" aria-label="Next card">${icon("next")}<i class="dot" hidden></i></button>
</div>
<div class="deck-title" id="axr-deck-title"><span class="deck-key"></span><span class="deck-kind"></span></div>
<div class="strip" role="tablist">${tab("home", "Home")}${tab("tasks", "Tasks")}${tab("activity", "Activity")}${tab("usage", "Usage")}${tab("admin", "Admin")}</div>
<div class="side"><button type="button" class="aside" hidden></button><div class="deck-actions">
<button type="button" id="axr-deck-thread" class="deck-thread" aria-label="Show thread" hidden>${icon("chat")}<span class="n"></span></button>
<button type="button" id="axr-deck-aside" class="deck-aside" aria-label="Put aside" hidden>${icon("minus")}</button>
<button type="button" id="axr-more-open" class="deck-more" aria-label="More" aria-haspopup="true" aria-expanded="false" aria-controls="axr-more">${icon("more")}<i class="dot" hidden></i></button>
</div></div>
<div id="axr-bars" aria-hidden="true"></div>
</div>
<div class="logrow" id="axr-more"><p id="axr-more-detail" class="more-detail" hidden></p><div id="axr-talk" hidden>
<button type="button" id="axr-talk-open" aria-label="Open the conversation" aria-describedby="axr-talk-preview"><canvas class="first-mate" aria-label="First mate"></canvas><span id="axr-talk-preview"></span><span class="talk-label">Talk</span><span id="axr-talk-rounds" hidden></span></button>
</div><button type="button" id="axr-theme" aria-label="Switch to light mode">${icon("theme")}</button><button type="button" id="axr-fullscreen" aria-label="Enter fullscreen" hidden>⛶</button></div>
<p id="axr-status" role="status" hidden></p>
</nav>
<p id="axr-reach" class="reach"${stage ? " hidden" : ""}>Infinitary is closed on the Mac</p>
<p id="axr-off" class="off-line" hidden>Changes are off until this Mac is back.</p>
<main data-view="home">
<div id="axr-stage">${card}</div>
<div id="axr-list" hidden></div>
<p id="axr-empty" class="empty"${stage && !stage.cards.length ? "" : " hidden"}><canvas class="first-mate large" aria-label="First mate"></canvas>No open cards. Nothing waits on you.</p>
</main>
<main data-view="tasks" hidden></main>
<main data-view="activity" hidden></main>
<main data-view="usage" hidden></main>
<main data-view="admin" hidden></main>
<div id="axr-foot">
${capsule('id="axr-message"', "Message to your first mate", "Give your first mate a task", true)}
</div>
<dialog id="axr-sheet" aria-label="Conversation">
<div class="sheet-head"><canvas class="first-mate" aria-label="First mate"></canvas><h2>Conversation</h2>${push ? '<button type="button" id="axr-alerts" class="choice" aria-haspopup="dialog">Alerts</button>' : ""}<button type="button" class="choice" data-close>Done</button></div>
<div class="segments"><button type="button" data-cv="all" aria-pressed="true">Everything</button><button type="button" data-cv="cards" aria-pressed="false">Cards</button></div>
<div class="conversation-scroll"><div class="sheet-body"></div><div id="axr-sending"></div></div>
</dialog>
${push ? `${alerts()}<script src="/notifications.js"></script>` : ""}
<dialog id="axr-record" aria-label="Task record">
<div class="sheet-head"><h2>Task</h2><button type="button" class="choice" data-close>Done</button></div>
<div class="sheet-body"></div>
</dialog>
</div>`;
}

export function signInPage(token: string, wrong: boolean): string {
  return `<main class="plain">
<h1>Sign in this device</h1>
<p>Type the key from <code>lan-key</code> in the infinitary-web config folder on the Mac.</p>
${wrong ? `<p class="note">That key is not right.</p>` : ""}
<form method="post" action="/signin">
<input type="hidden" name="token" value="${token}">
<label class="field">Key <input name="key" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>
<footer class="actions"><button type="submit" class="choice primary">Sign in</button></footer>
</form>
</main>`;
}

export function messagePage(message: string): string {
  return `<main class="plain"><a href="/">Home</a><h1>${escape(message)}</h1></main>`;
}
