"use strict";
if (typeof window !== "undefined" && window.htmx) window.htmx.config.history = false;
/** The server's key for a press; a restarted server has another, which the event stream and `freshKey` bring. */
let token = document.querySelector('meta[name="axr-token"]').content;
const pageCode = document.querySelector('meta[name="axr-code"]')?.content ?? "";
const root = document.getElementById("axr");
const byId = (id) => document.getElementById(id);

let statusTimer;
let reviewOffer;
function say(message, confirmation = false, offer) {
  const status = byId("axr-status");
  if (!status) return;
  reviewOffer = offer;
  clearTimeout(statusTimer);
  status.textContent = message;
  status.hidden = !message;
  status.classList.toggle("confirmation", confirmation);
  if (message && confirmation) statusTimer = setTimeout(() => say(""), 3000);
}
const failure = (code, message) => Object.assign(new Error(message), { code });
const uncertain = () => failure("NETWORK", "No confirmation from the Mac. Check there before sending it again.");
function accessFailure(answer) {
  if (answer.status === 401 || answer.type === "opaqueredirect" || answer.redirected)
    return failure("SIGN_IN", "Sign in again to use the web app.");
  if (answer.status === 403) return failure("ACCESS", "Access denied. Check your sign-in and network.");
}

async function freshKey() {
  try {
    const page = await (await get("/page")).json();
    if (typeof page?.token === "string" && page.token) {
      token = page.token;
      return;
    }
  } catch (error) {
    if (["SIGN_IN", "ACCESS"].includes(error.code)) throw error;
    readFailed(error);
  }
  throw failure("STALE_PAGE", "Could not reconnect to the Mac. Nothing was sent.");
}

async function post(path, data, again = true, method = "POST") {
  let answer;
  try {
    // Never let a redirect carry a submission to a second destination.
    answer = await fetch(path, {
      method,
      redirect: "manual",
      headers: { "content-type": "application/json", "x-axr-token": token },
      body: JSON.stringify(data),
    });
  } catch {
    throw uncertain();
  }
  const json = await answer.json().catch(() => null);
  // A protected submission has its own reply shape and is never replayed, even after a restart.
  if (path.endsWith("/keep")) {
    if (json?.kept === false || (answer.ok && json?.kept === true)) return json;
    throw accessFailure(answer) ?? uncertain();
  }
  // The server rejects an expired key before reading the submission. No other error permits a replay.
  if (answer.status === 403 && json?.code === "STALE_PAGE") {
    if (!again) throw failure("STALE_PAGE", "This page is out of date. Nothing was sent.");
    await freshKey();
    return post(path, data, false, method);
  }
  const denied = accessFailure(answer);
  if (denied && json?.code !== "READ_ONLY") throw denied;
  if (!json || typeof json !== "object" || Array.isArray(json) || json.code === "STALE_PAGE") throw uncertain();
  if (!answer.ok || json.error) {
    if (!json.error || typeof json.error !== "string" || ["BAD_ANSWER", "FAILED"].includes(json.code)) throw uncertain();
    throw failure(json.code, json.error);
  }
  return json;
}
async function get(path) {
  let answer;
  try { answer = await fetch(path, { redirect: "manual", headers: { accept: "application/json" } }); }
  catch { throw failure("NETWORK_READ", LOST); }
  const denied = accessFailure(answer);
  if (denied) throw denied;
  if (!answer.ok) {
    const body = await answer.json().catch(() => null);
    if (answer.status === 404 && path.startsWith("/cards/")) throw failure("CARD_UNAVAILABLE");
    throw failure(body?.code, body?.error);
  }
  return answer;
}

/* Words are always set as text: they come from agents and from other people's pages. */
function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter((child) => child !== undefined && child !== null && child !== ""));
  return node;
}
const SVG = "http://www.w3.org/2000/svg";
/** The first mate's mark, a hexagon. */
function mark(hot) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", hot ? "icon mark hot" : "icon mark");
  svg.setAttribute("aria-hidden", "true");
  for (const [tag, attributes] of [
    ["path", { d: "M12 2.5 20.5 7.3v9.4L12 21.5 3.5 16.7V7.3z" }],
    ["circle", { cx: 12, cy: 12, r: 3.2 }],
  ]) {
    const shape = document.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attributes)) shape.setAttribute(name, value);
    svg.append(shape);
  }
  return svg;
}
const clock = (at) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
function age(at) {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  return minutes < 60 * 24 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 60 / 24)}d`;
}
function day(at) {
  const date = new Date(at);
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
}

/* ---------- reach ---------- */

const CLOSED = "Infinitary is closed on the Mac";
const LOST = "This Mac is out of reach";
let off = false;

function setOff(node) {
  for (const control of node.querySelectorAll(".capsule textarea, .capsule button, .choice, .minus, .rowdone, .aside, .deck-aside"))
    if (!control.matches("[data-close]")) control.disabled = off;
}
function setReach(problem) {
  const line = byId("axr-reach");
  const was = off;
  if ((!problem && !off && line.hidden) || (problem && off && line.textContent.startsWith(`${problem} ·`))) return;
  off = Boolean(problem);
  if (off && (!was || !line.dataset.since)) line.dataset.since = clock(Date.now());
  if (!off) delete line.dataset.since;
  line.textContent = off ? `${problem} · since ${line.dataset.since}` : "";
  line.hidden = !off;
  byId("axr-off").hidden = !off;
  setOff(root);
}
// A background read can affect reachability or refresh the list, but never report the result of a write.
function readFailed(error) {
  if (error.code === "CARD_UNAVAILABLE") return readHome().catch((next) => {
    if (next.code !== "CARD_UNAVAILABLE") readFailed(next);
  });
  if (error.code === "NO_CHANNEL") setReach(CLOSED);
  else if (error.code === "NETWORK_READ") setReach(LOST);
  else if (!off) {
    const line = byId("axr-reach");
    line.textContent = ["SIGN_IN", "ACCESS"].includes(error.code) ? error.message : "Could not refresh this view.";
    line.hidden = false;
  }
}

async function cardRefusal(error, id, data, reply) {
  const reason = error.message.startsWith("No open card ") ? { message: "That card closed." } : error;
  try {
    await readHome();
  } catch (readError) {
    readFailed(readError);
    return reason;
  }
  // The server can distinguish a closed card from an unreleased one. Both disappear from the list.
  if (error.code === "CARD_UNAVAILABLE") return reason;
  const row = rowFor(id) ?? stage.aside.find((one) => one.id === id);
  if (!row || openingOf(row.version) !== openingOf(data.version)) return { message: "That card closed." };

  // A live update can redraw the same node while the press is in flight. Compare with the version we sent.
  if (reply || data.aside !== undefined || !row.version || row.version === data.version) return reason;
  if (view === "home" && id === shown && !inList() && current()?.dataset.axrVersion === row.version) {
    const buttons = current().querySelectorAll(".actions [data-axr-act], .actions [data-axr-done]");
    if ([...buttons].some((button) => !button.hidden && button.dataset.axrAct === data.action))
      return { message: "This card changed. Check it and press again.", offer: row };
  }
  return { message: "That card changed. Review the updated choices." };
}

let lastResult = 0;
async function submit(path, data, id, reply) {
  try {
    const answer = await post(path, data);
    lastResult++;
    return answer;
  } catch (error) {
    const result = ++lastResult;
    if (error.code === "NO_CHANNEL") setReach(CLOSED);
    const refused = id && ["REFUSED", "VALIDATION_ERROR", "CARD_UNAVAILABLE"].includes(error.code);
    const { message, offer } = refused ? await cardRefusal(error, id, data, reply) : error;
    const draft = refused && reply?.closest(".saved-draft");
    if (draft) draft.querySelector("summary").prepend(`${message} Reply not sent. `);
    else if (result === lastResult) say(message, false, offer);
  }
}

/* ---------- capsules ---------- */

const attached = new WeakMap();
const attachedTo = (capsule) => attached.get(capsule) ?? [];
const textOf = (capsule) => capsule?.querySelector("textarea").value.trim() ?? "";

function grow(capsule) {
  const field = capsule.querySelector("textarea");
  field.style.height = "auto";
  if (field.scrollHeight) field.style.height = `${field.scrollHeight}px`;
  capsule.classList.toggle("ready", Boolean(textOf(capsule) || attachedTo(capsule).length));
  const card = capsule.closest(".card");
  if (card) discloseDraft(card);
}

// A front choice sends the words from the back too. Never preview the separate protected inputs.
function discloseDraft(card) {
  const reply = card.querySelector("[data-axr-reply]");
  const words = textOf(reply);
  const files = attachedTo(reply).length;
  let cue = card.querySelector(":scope > .draft-cue");
  if (!words && !files) return cue?.remove();
  if (!cue) {
    cue = el("button", "draft-cue");
    cue.type = "button";
    cue.dataset.threadCue = "";
    card.querySelector(":scope > .actions").before(cue);
  }
  const ordinary = card.querySelector(".actions [data-axr-act]");
  const label = card.querySelector("[data-axr-keep]") ? `With ${ordinary?.textContent ?? "reply"}` : "Sends with choice";
  cue.replaceChildren(files ? "Send files first" : label, el("span", "", words), "Edit");
}

const sizeWords = (bytes) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

function drawChips(capsule) {
  const chips = capsule.querySelector(".chips");
  chips.replaceChildren(
    ...attachedTo(capsule).map((one, index) => {
      const button = one.thumb
        ? el("button", "", one.thumb)
        : el("button", "file", icon("file"), el("span", "name", one.name), el("span", "size", sizeWords(one.size)));
      button.type = "button";
      button.dataset.chip = index;
      button.setAttribute("aria-label", `Remove ${one.name}`);
      return button;
    }),
  );
  chips.hidden = !attachedTo(capsule).length;
  grow(capsule);
}

/** Drawn on a canvas, so the page's policy needs no `blob:` or `data:` picture source. */
async function thumbnail(file) {
  const canvas = el("canvas");
  canvas.width = canvas.height = 104;
  try {
    const bitmap = await createImageBitmap(file);
    const side = Math.min(bitmap.width, bitmap.height);
    canvas
      .getContext("2d")
      .drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 104, 104);
    bitmap.close();
  } catch {}
  return canvas;
}

function base64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** Refuses what the server would refuse, while the person still has the picker's choice in mind. */
async function attach(capsule, files) {
  const { limits, refusals, lane } = globalThis.axrLanes;
  const chosen = [...attachedTo(capsule)];
  const of = (kind) => chosen.filter((one) => one.kind === kind);
  let refused = "";
  for (const file of files) {
    // No lane takes more, so a larger file is not read at all.
    if (file.size > limits.fileBytes) {
      refused = refusals.files;
      continue;
    }
    const { kind } = lane(new Uint8Array(await file.arrayBuffer()));
    if (kind === "picture" && of(kind).length === limits.pictures) refused = refusals.pictures;
    else if (kind === "picture" && Math.ceil(file.size / 3) * 4 > limits.pictureChars) refused = refusals.pictureSize;
    else if (kind === "text" && of(kind).length === limits.texts) refused = refusals.texts;
    else if (kind === "file" && of(kind).reduce((sum, one) => sum + one.size, file.size) > limits.fileBytes)
      refused = refusals.files;
    else
      chosen.push({
        kind,
        name: file.name,
        size: file.size,
        data: await base64(file),
        thumb: kind === "picture" ? await thumbnail(file) : undefined,
      });
  }
  attached.set(capsule, chosen);
  drawChips(capsule);
  say(refused);
}

function clearCapsule(capsule) {
  capsule.querySelector("textarea").value = "";
  attached.delete(capsule);
  drawChips(capsule);
}

async function sendCapsule(capsule) {
  const text = textOf(capsule);
  const chosen = attachedTo(capsule);
  if (off || capsule.dataset.sending || (!text && !chosen.length)) return;
  const card = capsule.closest(".card");
  if (capsule !== byId("axr-message") && (!card || card !== current() || !onStage(card))) return;
  capsule.dataset.sending = "yes";
  const attachments = chosen.length ? { attachments: chosen.map(({ name, data }) => ({ name, data })) } : {};
  const named = chosen.length > 1 ? `${chosen[0].name} and ${chosen.length - 1} more` : chosen[0]?.name;
  // The Mac records a message of attachments alone without words, which the page draws as "Attachment".
  const pending = card ? null : optimisticTalk(text || named, text || "Attachment");
  if (card) {
    const id = card.dataset.axrId;
    const sent = await submit(`/cards/${encodeURIComponent(id)}/reply`, { text, ...attachments, version: card.dataset.axrVersion }, id, capsule);
    if (sent) {
      clearCapsule(capsule);
      say("Reply sent.", true);
      readThread(card).catch(readFailed);
      readHome().catch(readFailed);
    }
  } else {
    const visible = view === "home" && !inList() && byId("axr-stage").firstElementChild;
    const context = visible && visible === current() && onStage(visible)
      ? { card: shown, version: visible.dataset.axrVersion } : {};
    if (await submit("/say", { text, ...attachments, ...context })) {
      clearCapsule(capsule);
      say("");
      if (phone()) capsule.querySelector("textarea").blur();
      pending.accepted = true;
      if (pendingTalk.includes(pending)) renderTalk();
      readTalk().catch(readFailed);
    } else {
      pendingTalk = pendingTalk.filter((one) => one !== pending);
      renderTalk();
    }
  }
  delete capsule.dataset.sending;
}

/* ---------- questions in a card body ---------- */

const MISSING = "Answer first:";

// A "Something else" choice opens a text field, and its words are the answer.
const isWriteIn = (control) => control.matches("[data-inf-write-in]");
function writtenFor(choice) {
  let field = choice.axrWritten;
  if (!field) {
    field = document.createElement("input");
    field.className = "written";
    field.setAttribute("aria-label", "Your own words");
    const row = choice.closest("label") ?? choice;
    row.after(field);
    choice.axrWritten = field;
  }
  return field;
}
function showWritten(body) {
  for (const choice of body.querySelectorAll("input[data-inf-write-in]:is([type=radio],[type=checkbox])"))
    if (choice.checked || choice.axrWritten) writtenFor(choice).hidden = !choice.checked;
  for (const select of body.querySelectorAll("select")) {
    const picked = select.selectedOptions[0];
    const other = picked && isWriteIn(picked);
    if (other || select.axrWritten) writtenFor(select).hidden = !other;
  }
}

function answers(body) {
  const groups = new Map();
  for (const control of body.querySelectorAll("input[name], select[name], textarea[name]")) {
    // A control the person cannot reach is no question, as Infinitary's bridge reads it.
    if (control.closest("[hidden], [inert]")) continue;
    const name = control.getAttribute("name");
    const group = groups.get(name) ?? { name, values: [], box: false, required: false, first: control };
    groups.set(name, group);
    group.required ||= control.required;
    if (control.type === "checkbox" || control.type === "radio") {
      group.box ||= control.type === "checkbox";
      if (!control.checked) continue;
      group.values.push(isWriteIn(control) ? writtenFor(control).value.trim() : control.value);
    } else if (control.tagName === "SELECT" && control.selectedOptions[0] && isWriteIn(control.selectedOptions[0])) {
      group.values.push(writtenFor(control).value.trim());
    } else group.values.push(control.value.trim());
  }
  return summarize([...groups.values()]);
}

/** Each question's answer as a pair a press sends, and the required ones still unanswered. */
function summarize(groups) {
  const pairs = [];
  const missing = [];
  for (const group of groups) {
    const { name } = group;
    const values = group.values.filter(Boolean);
    if (group.required && values.length === 0) missing.push(name);
    for (const value of values) pairs.push([name, value]);
    // An emptied checkbox question says so, as the Infinitary window does.
    if (group.box && values.length === 0) pairs.push([name, ""]);
    group.answered = values.length > 0;
  }
  return { pairs, missing, groups };
}
/** A framed body's questions are read in its frame and sent here; a staged setting counts as one answered question. */
function answersOf(card) {
  const frame = frameOf(card);
  if (!frame) return answers(card.querySelector(".body"));
  const reading = frames.get(frame)?.reading;
  const read = summarize((reading?.fields ?? []).map((group) => ({ ...group, values: [...group.values] })));
  for (const [name] of reading?.staged ?? []) read.groups.push({ name, answered: true, staged: true });
  return read;
}

const isEnded = (card) => Boolean(card.querySelector('.head [data-kind="ended"]'));

/** The default button waits while a required question lacks an answer; the stepper counts picks. */
function drawFooter(card) {
  // An ended card keeps the original fields for reference. Leave its new footer's stepper hidden.
  if (isEnded(card)) return;
  const { missing, groups } = answersOf(card);
  card.querySelector("[data-axr-default]")?.classList.toggle("wait", missing.length > 0);
  const stepper = card.querySelector(".stepper");
  stepper.hidden = !groups.length;
  const picked = groups.filter((group) => group.answered).length;
  stepper.querySelector("span").textContent = missing.length
    ? `${missing.length} to answer`
    : `${picked} of ${groups.length} picked`;
}

function step(card, by) {
  const { groups } = answersOf(card);
  const at = (Number(card.dataset.step ?? (by > 0 ? -1 : 0)) + by + groups.length) % groups.length;
  card.dataset.step = at;
  const frame = frameOf(card);
  if (frame) return frame.contentWindow?.postMessage({ type: "step", at }, "*");
  const control = groups[at].first;
  for (let node = control.parentElement; node; node = node.parentElement)
    if (node.tagName === "DETAILS") node.open = true;
  (control.closest("fieldset") ?? control).scrollIntoView({ block: "center", behavior: "smooth" });
  control.focus({ preventScroll: true });
}

/* ---------- a body that runs its own code, in its sealed frame (public/frame.js) ---------- */

const frameOf = (card) => card?.querySelector(":scope .body.framed > iframe") ?? undefined;
/** Per frame: whether its bridge said ready, its last reading, and what waits on it. */
const frames = new WeakMap();
const MEDIA_FILE = /^[A-Za-z0-9_][A-Za-z0-9_-]*\.(mp4|gif|m4a|mp3|wav)$/;
const pageTheme = () => (document.documentElement.dataset.theme === "light" ? "light" : "dark");
const compactText = () => media("(min-width: 1024px) and (hover: hover) and (pointer: fine)");
const toFrame = (frame, message) => frame.contentWindow?.postMessage(message, "*");

/**
 * Made here rather than drawn by the server, so its address carries the device's theme and text size.
 * Moving the frame in the page loads its document again; the bridge then gets its picks back.
 */
function startFrame(card, restore) {
  const body = card.querySelector(".body.framed");
  if (!body || frameOf(card)) return;
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("allow", "autoplay; fullscreen");
  frame.title = card.querySelector("h1")?.textContent ?? "Card";
  // Each document the frame loads, a reload after the frame moved included, says ready before anything else.
  const state = { ready: false, reading: restore, waiting: new Map(), typing: false, loads: 0, readies: 0, returns: 0 };
  frames.set(frame, state);
  const address = `${body.dataset.axrFrame}&theme=${pageTheme()}${compactText() ? "&text=compact" : ""}`;
  frame.addEventListener("load", () => {
    const loads = ++state.loads;
    // A sandboxed document may still send its own frame to another address, which no browser lets the card's
    // bridge cancel. A document that never says ready is not the card's: the card's own comes back, with its picks.
    setTimeout(() => {
      if (state.loads !== loads || state.readies >= loads || state.returns >= 3 || !frame.isConnected) return;
      state.returns += 1;
      state.ready = false;
      state.loads = state.readies = 0;
      frame.src = address;
    }, 1500);
  });
  frame.src = address;
  body.append(frame);
}

let collecting = 0;
/** A fresh reading of the frame's questions, or its last one when the frame does not answer within a second. */
function collect(frame) {
  const state = frames.get(frame);
  if (!state?.ready) return Promise.resolve({ reading: state?.reading, how: "fallback" });
  const id = `collect-${++collecting}`;
  return new Promise((resolve) => {
    const late = setTimeout(() => {
      state.waiting.delete(id);
      resolve({ reading: state.reading, how: "fallback" });
    }, 1000);
    state.waiting.set(id, (reading) => {
      clearTimeout(late);
      resolve({ reading, how: "fresh" });
    });
    toFrame(frame, { type: "collect", id });
  });
}

const strings = (list) => Array.isArray(list) && list.every((one) => typeof one === "string");
/** Only the shape the page reads is kept from what a frame says. */
function readingFrom(data) {
  const fields = Array.isArray(data.fields) ? data.fields.slice(0, 500).filter((group) =>
    group && typeof group.name === "string" && strings(group.values)).map((group) =>
    ({ name: group.name, values: group.values.slice(0, 100), box: group.box === true, required: group.required === true })) : [];
  const staged = Array.isArray(data.staged) ? data.staged.slice(0, 100).filter((one) => strings(one) && one.length === 2) : [];
  const picks = Array.isArray(data.picks) ? data.picks.slice(0, 500).filter((pick) => pick && typeof pick === "object" && typeof pick.name === "string") : [];
  const recordings = Array.isArray(data.recordings) ? data.recordings.slice(0, 20).filter((one) =>
    one && typeof one.name === "string" && MEDIA_FILE.test(one.name) && typeof one.label === "string").map((one) =>
    ({ name: one.name, label: one.label.slice(0, 300), sound: one.sound === true, shown: one.shown !== false })) : undefined;
  return { fields, staged, picks, recordings };
}

/**
 * A recording the card carries but keeps hidden plays here, on the page, from the card's media route: so a
 * card whose script never starts, or never reveals its player, still lets the person watch what it names.
 */
function drawRecordings(card, recordings) {
  const body = card.querySelector(".body.framed");
  if (!body || !recordings) return;
  let shelf = body.querySelector(":scope > .frame-recordings");
  const hidden = recordings.filter((one) => !one.shown);
  const names = hidden.map((one) => one.name).join("/");
  if ((shelf?.dataset.names ?? "") === names) return;
  shelf?.remove();
  if (!hidden.length) return;
  shelf = el("div", "frame-recordings");
  shelf.dataset.names = names;
  for (const one of hidden) {
    const source = `/cards/${encodeURIComponent(card.dataset.axrId)}/media/${one.name}`;
    const kind = one.name.split(".").pop();
    let player;
    if (kind === "gif") {
      player = document.createElement("img");
      player.alt = one.label;
    } else {
      player = document.createElement(kind === "mp4" ? "video" : "audio");
      player.controls = true;
      player.preload = "metadata";
      player.setAttribute("playsinline", "");
      player.muted = kind === "mp4" && !one.sound;
      if (one.label) player.setAttribute("aria-label", one.label);
    }
    player.src = source;
    shelf.append(el("figure", "", player, ...(one.label ? [el("figcaption", "", one.label)] : [])));
  }
  body.append(shelf);
}

/** A displaced framed card's draft names its picks and settings, since its frame closes with it. */
function framedPicks(reading) {
  const list = el("ul", "draft-picks");
  for (const group of reading?.fields ?? []) {
    const values = group.values.filter(Boolean);
    if (values.length) list.append(el("li", "", `${group.name}: ${values.join(", ")}`));
  }
  for (const [name] of reading?.staged ?? []) list.append(el("li", "", `${name}: settings made in the card`));
  return el("div", "body", list);
}

function themeFrames() {
  for (const frame of document.querySelectorAll(".body.framed > iframe"))
    if (frames.get(frame)?.ready) toFrame(frame, { type: "theme", theme: pageTheme(), compact: compactText() });
}

/** Messages count only from a frame this page made for a card; nothing a frame says presses a choice. */
function frameMessage(event) {
  const data = event.data;
  if (!data || typeof data !== "object" || data.axrFrame !== 1 || typeof data.type !== "string") return;
  const frame = [...document.querySelectorAll(".body.framed > iframe")].find((one) => one.contentWindow === event.source);
  const state = frame && frames.get(frame);
  const card = frame?.closest(".card");
  if (!state || !card) return;
  if (data.type === "ready") {
    frame.style.height = "";
    state.ready = true;
    state.readies += 1;
    toFrame(frame, { type: "theme", theme: pageTheme(), compact: compactText() });
    if (state.reading?.picks?.length || state.reading?.staged?.length)
      toFrame(frame, { type: "restore", picks: state.reading.picks ?? [], staged: state.reading.staged ?? [] });
    return;
  }
  if (!state.ready) return;
  if (data.type === "height") {
    const px = Number(data.px);
    if (Number.isFinite(px)) frame.style.height = `${Math.max(0, Math.min(Math.ceil(px), 100000))}px`;
    if (px > 0 && visibleCard() === card) reportSeen(card, rowFor(shown));
  } else if (data.type === "answers") {
    state.reading = readingFrom(data);
    drawFooter(card);
    drawRecordings(card, state.reading.recordings);
  } else if (data.type === "collected") {
    const reading = readingFrom(data);
    state.reading = reading;
    state.waiting.get(data.id)?.(reading);
    state.waiting.delete(data.id);
  } else if (data.type === "touched") touched.add(card.dataset.axrId);
  else if (data.type === "focus") state.typing = data.typing === true;
  else if (data.type === "link" && typeof data.href === "string") {
    let url;
    try { url = new URL(data.href); } catch { return; }
    if (url.protocol === "https:" && !url.username && !url.password) window.open(url.href, "_blank", "noopener,noreferrer");
  } else if (data.type === "action" && typeof data.id === "string") {
    // As on the Mac, a script never presses: a choice with an effect is not even pointed at.
    const button = [...card.querySelectorAll(".actions [data-axr-act]")].find((one) => one.dataset.axrAct === data.id);
    if (!button || button.hidden || button.hasAttribute("data-axr-effect")) return;
    button.classList.add("pointed");
    setTimeout(() => button.classList.remove("pointed"), 1600);
  } else if (data.type === "draft" && typeof data.words === "string") {
    const reply = card.querySelector("[data-axr-reply]");
    if (!reply) return;
    if (phone() && !onBack(card)) setThread(card, "open");
    reply.querySelector("textarea").value = data.words.slice(0, 20000);
    grow(reply);
  } else if (data.type === "media" && typeof data.name === "string" && MEDIA_FILE.test(data.name)) {
    get(`/cards/${encodeURIComponent(card.dataset.axrId)}/media/${data.name}`)
      .then((answer) => answer.blob())
      .then((blob) => toFrame(frame, { type: "media", name: data.name, blob }), () => toFrame(frame, { type: "media", name: data.name }));
  }
}
/* ---------- the pager ---------- */

let stage = null;
let shown;
const cards = new Map();
const touched = new Set();
const unread = new Set();

const rowFor = (id) => stage?.cards.find((card) => card.id === id);
const versionIn = (id) => rowFor(id)?.version;
const current = () => (shown ? cards.get(shown) : undefined);

// Ending a card can keep the offer while replacing its choices with Close.
function needsRedraw(card) {
  const row = rowFor(card.dataset.axrId);
  return (Boolean(row?.version) && row.version !== card.dataset.axrVersion) ||
    (row?.kind === "ended" && !isEnded(card));
}

// A draft may outlive its row. A new opening, even with the same id, is not its destination.
function onStage(card) {
  const row = rowFor(card.dataset.axrId);
  return Boolean(row) && openingOf(row.version) === openingOf(card.dataset.axrVersion);
}

function updateControls(card) {
  const available = onStage(card);
  const revised = available && needsRedraw(card);
  for (const control of card.querySelectorAll("[data-axr-aside], [data-axr-reply] .send, [data-axr-reply] .attach, [data-axr-act], [data-axr-keep], [data-axr-done]"))
    control.hidden = !available;
  // Leave the author's own hidden attributes intact.
  card.toggleAttribute("data-axr-unavailable", !available);
  card.toggleAttribute("data-axr-revising", revised);
}

// Keep displaced drafts in this page only, outside the live card and message composers.
function keepDraft(card, keepPicks) {
  const reply = card.querySelector("[data-axr-reply]");
  const hasReply = textOf(reply) || attachedTo(reply).length;
  const body = keepPicks && touched.has(card.dataset.axrId) && card.querySelector(".body");
  if (!hasReply && !body) return;
  const draft = el("details", "saved-draft", el("summary", "", `Draft: ${card.querySelector("h1").textContent}`));
  if (body && frameOf(card)) draft.append(framedPicks(frames.get(frameOf(card))?.reading));
  else if (body) {
    for (const control of body.querySelectorAll("button, .downloads")) control.remove();
    draft.append(body);
  }
  if (hasReply) {
    reply.querySelector(".send").remove();
    reply.querySelector(".attach").remove();
    draft.append(reply);
  }
  const discard = el("button", "choice", "Discard draft");
  discard.type = "button";
  discard.addEventListener("click", () => draft.remove());
  draft.append(discard);
  draft.addEventListener("toggle", () => { if (draft.open && hasReply) grow(reply); });
  byId("axr-message").before(draft);
}

const secretInputs = (card) => [...card.querySelectorAll("input[data-axr-secret]")];
const hasSecrets = (card) => secretInputs(card).some((field) => field.value);
// Like Infinitary's SecretField, give each CR and LF one masked position. A native password paste drops both.
const multiline = new WeakMap();
const secretValue = (field) => multiline.get(field)?.value ?? field.value;
function holdSecret(field, value) {
  if (/[\r\n]/.test(value)) multiline.set(field, { value });
  else multiline.delete(field);
}
function pasteSecret(event) {
  event.preventDefault();
  const field = event.target;
  const text = event.clipboardData?.getData("text/plain");
  if (!text || field.readOnly || field.disabled) return;
  const old = secretValue(field);
  holdSecret(field, old.slice(0, field.selectionStart) + text + old.slice(field.selectionEnd));
  field.setRangeText(text.replace(/[\r\n]/g, " "), field.selectionStart, field.selectionEnd, "end");
}
function editSecret(field) {
  const old = multiline.get(field);
  if (!old) return;
  // Replay only the changed range. An autofill with no beforeinput replaces the entire value.
  if (old.start === undefined) return multiline.delete(field);
  const after = field.selectionStart;
  const from = Math.min(old.start, after);
  const end = old.value.length - (field.value.length - after);
  holdSecret(field, old.value.slice(0, from) + field.value.slice(from, after) + old.value.slice(end));
}
function clearSecret(field) {
  multiline.delete(field);
  field.value = "";
}

function retire(id) {
  const card = cards.get(id);
  secretInputs(card).forEach(clearSecret);
  card.remove();
  keepDraft(card, true);
  cards.delete(id);
  touched.delete(id);
}

/** Answering it: a pick, typed words, attachments, or the cursor inside it. */
function busyWith(id) {
  const card = cards.get(id);
  if (!card || !onStage(card)) return false;
  const reply = card.querySelector("[data-axr-reply]");
  return touched.has(id) || hasSecrets(card) || Boolean(textOf(reply) || (reply && attachedTo(reply).length)) || card.contains(document.activeElement);
}

function wireBody(body) {
  body.addEventListener("submit", (event) => event.preventDefault());
}

function adopt(card) {
  cards.set(card.dataset.axrId, card);
  localTimes(card.querySelector(".thread-list"));
  startFrame(card);
  wireBody(card.querySelector(".body"));
  showWritten(card.querySelector(".body"));
  drawFooter(card);
  updateControls(card);
  setOff(card);
}

/** The offer and the opening a version names; a new opening is a new question, so its picks do not carry over. */
const openingOf = (version = "") => version.split("/")[1] ?? "";

/** What a person changed in a body, by question name: only changes, so a control they left alone follows the new proposal. */
function picksOf(body) {
  const picks = [];
  for (const control of body.querySelectorAll("input[name], select[name], textarea[name]")) {
    const name = control.getAttribute("name");
    if (control.type === "checkbox" || control.type === "radio") {
      if (control.checked === control.defaultChecked) continue;
      picks.push({ name, value: control.value, checked: control.checked, written: control.axrWritten?.value ?? "" });
    } else if (control.tagName === "SELECT") {
      const chosen = control.selectedOptions[0];
      if (!chosen || chosen.defaultSelected) continue;
      picks.push({ name, value: chosen.value, label: chosen.textContent, written: control.axrWritten?.value ?? "" });
    } else if (control.value !== control.defaultValue) picks.push({ name, value: control.value, text: true });
  }
  return picks;
}

/** A pick whose question or choice no longer exists is dropped: that question starts at the new proposal. */
function putPicks(body, picks) {
  for (const pick of picks) {
    const controls = [...body.querySelectorAll("input[name], select[name], textarea[name]")].filter((one) => one.getAttribute("name") === pick.name);
    if (pick.text) {
      const field = controls.find((one) => one.type !== "checkbox" && one.type !== "radio" && one.tagName !== "SELECT");
      if (field) field.value = pick.value;
    } else if (pick.label !== undefined) {
      const select = controls.find((one) => one.tagName === "SELECT");
      const option = select && [...select.options].find((one) => one.value === pick.value && one.textContent === pick.label);
      if (option) {
        option.selected = true;
        if (isWriteIn(option)) writtenFor(select).value = pick.written;
      }
    } else {
      const box = controls.find((one) => one.value === pick.value && (one.type === "checkbox" || one.type === "radio"));
      if (!box) continue;
      box.checked = pick.checked;
      if (pick.checked && isWriteIn(box)) writtenFor(box).value = pick.written;
    }
  }
}

/** Every scrollable place a redraw could move: the page, the card's ancestors and its body. */
function scrollsOf(card) {
  const places = [document.scrollingElement, card, card.querySelector(".body")];
  for (let node = card.parentElement; node; node = node.parentElement) places.push(node);
  return places.filter(Boolean).map((node) => [node, node.scrollTop]);
}

/** A text field in the body that has the cursor: a redraw there would pull the words from under it. */
const typingInBody = (card) =>
  card.contains(document.activeElement) && card.querySelector(".body").contains(document.activeElement) &&
  (document.activeElement.matches("input:not([type=checkbox], [type=radio]), textarea") ||
    (document.activeElement === frameOf(card) && frames.get(frameOf(card))?.typing === true));

/** Within one opening, keep the reply nodes for their attachments and caret, and carry picks by question name. */
function redraw(card, fresh) {
  const id = card.dataset.axrId;
  const sameOpening = openingOf(card.dataset.axrVersion) === openingOf(fresh.dataset.axrVersion);
  if (!sameOpening) {
    retire(id);
    adopt(fresh);
    return fresh;
  }
  if (onBack(card) && isEnded(fresh)) setThread(card, "closed");
  const oldFrame = frameOf(card);
  // A framed body's picks and settings were read in its frame; a cleaned one's are read here.
  const carried = oldFrame ? frames.get(oldFrame)?.reading : { picks: picksOf(card.querySelector(".body")), staged: [] };
  const picks = carried?.picks ?? [];
  const oldBody = card.querySelector(".body");
  const scrolls = scrollsOf(card);
  card.dataset.axrVersion = fresh.dataset.axrVersion;
  card.dataset.width = fresh.dataset.width;
  const face = card.querySelector(".face");
  const freshFace = fresh.querySelector(".face");
  face.querySelector(".head").replaceWith(freshFace.querySelector(".head"));
  face.querySelector("h1").replaceWith(freshFace.querySelector("h1"));
  for (const note of face.querySelectorAll(":scope > .note")) note.remove();
  const body = face.querySelector(".body");
  body.before(...freshFace.querySelectorAll(":scope > .note"));
  // A new pass can ask for fewer secrets or a different version. Only refusal words survive it.
  secretInputs(card).forEach(clearSecret);
  face.querySelector(":scope > [data-axr-secrets]")?.remove();
  face.querySelector(":scope > .steps")?.remove();
  const freshBody = freshFace.querySelector(".body");
  body.replaceWith(freshBody);
  freshBody.after(...freshFace.querySelectorAll(":scope > [data-axr-secrets], :scope > .steps"));
  const actions = fresh.querySelector(":scope > .actions");
  const refusal = card.querySelector(":scope > .actions > .keep-refusal");
  if (refusal) actions.prepend(refusal);
  card.querySelector(":scope > .actions").replaceWith(actions);
  const reply = card.querySelector("[data-axr-reply]");
  const newReply = fresh.querySelector("[data-axr-reply]");
  if (!reply && newReply) card.querySelector(".actions").before(newReply);
  if (reply && !newReply) {
    keepDraft(card, false);
    if (card.contains(reply)) reply.remove();
  }
  discloseDraft(card);
  wireBody(freshBody);
  if (freshBody.matches(".framed")) startFrame(card, carried);
  else putPicks(freshBody, picks);
  showWritten(freshBody);
  applyKey(card);
  drawFooter(card);
  updateControls(card);
  setOff(card);
  for (const [node, top] of scrolls) (node === oldBody ? freshBody : node).scrollTop = top;
  return card;
}

/** The task key in a card's head, from the board the list was read with. */
function applyKey(card) {
  const key = stage?.cards.concat(stage.aside).find((row) => row.id === card.dataset.axrId)?.taskKey;
  const head = card.querySelector(".head");
  const have = head.querySelector(".key");
  if (key && have) have.textContent = key;
  else if (key) head.querySelector(".chip").after(el("span", "key", key));
  else have?.remove();
}

/** A body field with the cursor holds a redraw back; it draws once the cursor leaves. */
let waitingOnField = false;
function settle(card, fresh) {
  if (typingInBody(card)) {
    waitingOnField = true;
    return;
  }
  redraw(card, fresh);
}

async function fetchCard(id) {
  const html = await (await get(`/cards/${encodeURIComponent(id)}/fragment`)).text();
  const holder = document.createElement("template");
  holder.innerHTML = html;
  return holder.content.querySelector(".card");
}

/**
 * Where the pager goes when a card leaves, as the Mac's stack does (`departureIndex`): the
 * first unread card, else the nearest after where it was, else the nearest before it.
 * `was` is the order it left from; `now` holds the cards still there.
 */
function departure(was, now, leaving, unread) {
  const first = now.find((id) => id !== leaving && unread.includes(id));
  if (first) return first;
  const at = was.indexOf(leaving);
  const neighbours = at < 0 ? [] : [...was.slice(at + 1), ...was.slice(0, at).reverse()];
  return neighbours.find((id) => id !== leaving && now.includes(id)) ?? now.find((id) => id !== leaving);
}

/** The card a press on another would bring up, read ahead so it shows as soon as the app confirms. */
const readingAhead = new Map();
const cardAfter = (id) => {
  const ids = (stage?.cards ?? []).map((card) => card.id);
  return ids.includes(id) ? departure(ids, ids, id, [...unread]) : undefined;
};
function readAhead(id) {
  if (!id || cards.has(id) || readingAhead.has(id)) return;
  readingAhead.set(
    id,
    fetchCard(id)
      .then((card) => { if (card && onStage(card) && !cards.has(id)) adopt(card); })
      // A failed read leaves the press to fetch the card as it did before.
      .catch(() => {})
      .finally(() => readingAhead.delete(id)),
  );
}

/* The face and its back share the same actions and draft. A flip never moves the sealed frame. */
const besideRoom = () => media("(min-width: 720px)");
const phone = () => media("(width < 720px)");
const threadShown = (card) => card.dataset.thread === "open" || (card.dataset.thread === "rest" && besideRoom());
const onBack = (card) => card?.dataset.thread === "open" && !besideRoom();
function localTimes(node) {
  for (const time of node.querySelectorAll("time[datetime]")) time.textContent = clock(Date.parse(time.getAttribute("datetime")));
}
function threadScroller(card) {
  return onBack(card) ? card : card.querySelector(".thread-list");
}
function threadToFoot(card) {
  if (!threadShown(card)) return;
  const scroller = threadScroller(card);
  scroller.scrollTop = scroller.scrollHeight;
}
function setThread(card, state) {
  const opening = state === "open";
  if (phone() && opening && !onBack(card)) card.frontTop = card.scrollTop;
  card.dataset.thread = state;
  if (phone()) {
    if (!media("(prefers-reduced-motion: reduce)")) {
      card.animate([{ transform: `perspective(1400px) rotateY(${opening ? 90 : -90}deg)` }, { transform: "none" }],
        { duration: 260, easing: "ease-out" });
    }
    if (!opening) card.scrollTop = card.frontTop ?? 0;
    else if (card.querySelector(".capsule")) grow(card.querySelector(".capsule"));
  }
  if (opening) {
    threadToFoot(card);
    readAuthorLine(card);
  }
  if (visibleCard() === card) reportSeen(card, rowFor(shown));
  if (card.querySelector("[data-axr-reply] textarea") === document.activeElement && !phone()) return;
  const next = opening ? (besideRoom() ? ".thread-collapse" : ".thread-done") : ".thread-open";
  card.querySelector(next)?.focus({ preventScroll: true });
}

const threadReads = new WeakMap();
function readThread(card) {
  const active = threadReads.get(card);
  if (active) {
    active.dirty = true;
    return active.promise;
  }
  const state = { dirty: true };
  state.promise = (async () => {
    while (state.dirty) {
      state.dirty = false;
      const html = await (await get(`/cards/${encodeURIComponent(card.dataset.axrId)}/thread`)).text();
      if (!onStage(card) || card.axrThread === html) continue;
      card.axrThread = html;
      const fresh = document.createElement("template");
      fresh.innerHTML = html;
      const list = card.querySelector(".thread-list");
      const had = list.children.length;
      const scroller = threadScroller(card);
      const follow = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 24;
      const cue = fresh.content.querySelector(".thread-cue");
      card.querySelector(".thread-cue").replaceWith(cue);
      const opener = card.querySelector(".thread-open");
      opener.setAttribute("aria-label", cue.getAttribute("aria-label") ?? "Start a thread");
      const lines = fresh.content.querySelector(".thread-list");
      list.dataset.update = lines.dataset.update;
      list.replaceChildren(...lines.childNodes);
      localTimes(list);
      opener.querySelector(".n").textContent = list.children.length;
      if (list.children.length > had) {
        const mine = list.lastElementChild?.dataset.who === "captain";
        if (threadShown(card)) {
          if (follow || mine) threadToFoot(card);
        } else if (besideRoom() && visibleCard() === card) setThread(card, "open");
        else if (card.dataset.thread === "none") card.dataset.thread = "rest";
        if (!mine) markAuthorLine(card);
      }
      if (current() === card) syncAttention();
    }
  })().finally(() => threadReads.delete(card));
  threadReads.set(card, state);
  return state.promise;
}

/* ---------- released updates and the visible card's work ---------- */
let mate;
let mateBusy = false;
const working = (row) => row?.mate ? (mateBusy ? "running" : undefined) : row?.working;
function visibleCard() {
  const card = current();
  if (document.hidden || view !== "home" || inList() || moreOpen() || (sheet.open && !docked()) || byId("axr-record").open || byId("axr-notifications")?.open) return;
  if (card && card.parentElement === byId("axr-stage") && onStage(card) && !needsRedraw(card)) return card;
}
function readAuthorLine(card) {
  if (!threadShown(card) || visibleCard() !== card) return;
  card.querySelector(".thread-open").classList.remove("unread");
  const line = card.querySelector(".thread-list .fresh");
  if (line) setTimeout(() => line.classList.remove("fresh"), 4000);
}
function lastAuthorLine(list) {
  const line = list?.lastElementChild;
  return ["crewmate", "firstmate"].includes(line?.dataset.who) ? line : undefined;
}
function markAuthorLine(card) {
  const line = lastAuthorLine(card.querySelector(".thread-list"));
  if (!line) return;
  line.classList.add("fresh");
  card.querySelector(".thread-open").classList.add("unread");
  readAuthorLine(card);
}

function updateDrawn(card, updateId) {
  const list = card.querySelector(".thread-list");
  if (list.dataset.update !== updateId) return false;
  // The phone hides the face on a flip. Only a drawn answer counts there, not an empty thread.
  if (onBack(card)) return lastAuthorLine(list)?.querySelector("p").getBoundingClientRect().height > 0;
  const frame = frameOf(card);
  return !frame || (frames.get(frame)?.ready && frame.getBoundingClientRect().height > 0);
}
const sightings = new Map();
function reportSeen(card, row) {
  if (!row.updateId || row.seen || !openingOf(row.version) || off || !window.requestAnimationFrame) return;
  // Replies can change the update without changing the offer. Wait for the matching lines to
  // draw and recheck after paint: neither a prefetch nor a card behind a modal counts.
  if (!updateDrawn(card, row.updateId)) return;
  const stamp = JSON.stringify([row.version, row.updateId]);
  if (sightings.get(row.id) === stamp) return;
  sightings.set(row.id, stamp);
  markAuthorLine(card);
  requestAnimationFrame(() => requestAnimationFrame(async () => {
    if (sightings.get(row.id) !== stamp) return;
    if (visibleCard() !== card || rowFor(shown)?.updateId !== row.updateId || rowFor(shown)?.seen || versionIn(shown) !== row.version ||
        !card.getClientRects().length || !updateDrawn(card, row.updateId)) {
      sightings.delete(row.id);
      return;
    }
    try {
      await post(`/cards/${encodeURIComponent(row.id)}/seen`, { version: row.version, updateId: row.updateId });
      if (sightings.get(row.id) === stamp && rowFor(row.id)?.updateId === row.updateId) {
        unread.delete(row.id);
        rowFor(row.id).seen = true;
        clearAlerts?.([...stage.cards, ...stage.aside]);
        drawPager();
      }
    } catch (error) {
      if (sightings.get(row.id) === stamp) sightings.delete(row.id);
      if (error.code === "NO_CHANNEL") setReach(CLOSED);
    }
  }));
}
let clearAlerts;
function syncUnread(now) {
  clearAlerts?.([...now.cards, ...now.aside]);
  const open = new Set();
  for (const row of [...now.cards, ...now.aside]) {
    open.add(row.id);
    if (row.updateId) {
      if (row.seen) unread.delete(row.id);
      else unread.add(row.id);
    }
  }
  for (const id of unread) if (!open.has(id)) unread.delete(id);
  for (const id of sightings.keys()) if (!open.has(id)) sightings.delete(id);
}

let watching;
let lastLiveRead = -Infinity;
function paintWork(card) {
  const row = rowFor(card.dataset.axrId);
  const activity = working(row);
  const status = card.querySelector(".work-line");
  const cue = card.querySelector(".work-cue");
  const live = card.querySelector(".live-words");
  const active = watching?.card === card ? watching : undefined;
  const saved = !activity && row?.waitingAnswer;
  const line = saved ? "Saved. Not picked up yet; the card comes back when the answer lands."
    : activity === "starting" ? "Waking up…" : activity ? `working${active?.step ? ` · ${active.step}` : "…"}` : "";
  const atFoot = onBack(card) && card.scrollHeight - card.scrollTop - card.clientHeight < 24;
  for (const node of [status, cue]) {
    node.hidden = !line;
    node.classList.toggle("saved", Boolean(saved));
    node.textContent = line;
  }
  card.querySelector(".thread-open").classList.toggle("working", Boolean(activity));
  live.hidden = !active?.text;
  live.textContent = active?.text ?? "";
  if (atFoot) threadToFoot(card);
}
function requestWords(step = false) {
  const target = watching;
  if (!target || target.ended) return;
  target.stepNeeded ||= step;
  if (target.reading) {
    target.dirty = true;
    return;
  }
  if (target.timer) return;
  // Coalesce a burst, retaining its trailing edge. Keep the time budget across card switches.
  target.timer = setTimeout(async () => {
    target.timer = undefined;
    if (watching !== target || visibleCard() !== target.card) return;
    lastLiveRead = performance.now();
    const generation = target.generation;
    const query = new URLSearchParams({ version: target.version, step: target.stepNeeded ? "1" : "0" });
    const updatingStep = target.stepNeeded;
    target.stepNeeded = false;
    target.reading = true;
    try {
      const answer = await (await get(`/cards/${encodeURIComponent(target.card.dataset.axrId)}/live?${query}`)).json();
      if (watching !== target || target.generation !== generation || visibleCard() !== target.card) return;
      if (answer && answer.taskId !== target.taskId) return;
      target.text = answer?.text;
      if (updatingStep) target.step = answer?.step;
      paintWork(target.card);
    } catch (error) {
      if (target === watching && generation === target.generation) readFailed(error);
    } finally {
      target.reading = false;
      if (target === watching && target.dirty) {
        target.dirty = false;
        requestWords();
      }
    }
  }, Math.max(0, Math.ceil(lastLiveRead + 1000 - performance.now())));
}
function liveChanged({ taskId, type }) {
  if (!watching || watching.taskId !== taskId) return;
  if (type !== "assistant_delta") {
    watching.generation++;
    watching.text = watching.step = "";
    paintWork(watching.card);
  }
  if (["turn_end", "turn_failed", "task_finished"].includes(type)) {
    clearTimeout(watching.timer);
    watching.ended = true;
    return;
  }
  if (watching.ended) {
    watching.ended = false;
    watching.timer = undefined;
    watching.stepNeeded = true;
  }
  requestWords(type !== "assistant_delta");
}
function syncAttention(reset = false) {
  const card = visibleCard();
  const row = card && rowFor(shown);
  const taskId = row?.working === "running" ? row.taskId : undefined;
  if (watching && (reset || watching.card !== card || watching.taskId !== taskId || watching.version !== row?.version)) {
    clearTimeout(watching.timer);
    watching = undefined;
  }
  if (!card || !row) return;
  if (threadShown(card) && card.querySelector(".thread-open.unread")) readAuthorLine(card);
  if (taskId && !watching) {
    watching = { card, taskId, version: row.version, generation: 0 };
    requestWords(true);
  }
  paintWork(card);
  reportSeen(card, row);
}

async function openNotice({ kind, id, life, asideOnly }) {
  if (asideOnly && !stage?.aside.some((one) => one.id === id)) return;
  if (byId("axr-record").open) byId("axr-record").close();
  if (kind === "talk") {
    segment = "all";
    for (const button of sheet.querySelectorAll("[data-cv]")) button.setAttribute("aria-pressed", String(button.dataset.cv === segment));
    await openConversation();
    byId(`axr-round-${id}`)?.scrollIntoView({ block: "nearest" });
    return;
  }
  if (kind !== "card" && kind !== "reply") return;
  await readHome();
  const row = rowFor(id) ?? stage.aside.find((one) => one.id === id);
  if (!row || (life && openingOf(row.version) !== life)) return;
  await openInDeck(row, kind === "reply");
}

async function openInDeck(row, reply) {
  const away = stage.aside.find((one) => one.id === row.id);
  if (openingOf((rowFor(row.id) ?? away)?.version) !== openingOf(row.version)) return;
  if (sheet.open && !docked()) sheet.close();
  if (byId("axr-record").open) byId("axr-record").close();
  listing = fromList = false;
  openTab("home");
  if (away) await putAside(row.id, false);
  else await show(row.id);
  if (shown !== row.id || openingOf(versionIn(shown)) !== openingOf(row.version) || !current()) return;
  if (reply) setThread(current(), "open");
  else if (onBack(current())) setThread(current(), "rest");
}

function replyPill(row) {
  byId("axr-reply-pill")?.remove();
  const pill = el("button", "pill reply-pill", el("strong", "", "REPLY"), el("span", "", row.title));
  pill.type = "button";
  pill.id = "axr-reply-pill";
  pill.dataset.card = row.id;
  pill.addEventListener("click", async () => {
    pill.remove();
    await openInDeck(row, true).catch(readFailed);
  });
  (byId("axr-record").open ? byId("axr-record") : sheet.open && !docked() ? sheet : root).append(pill);
  setTimeout(() => pill.remove(), 5000);
}

let showing = 0;
/** Only one live form belongs on stage. Other open cards keep their picks in detached nodes. */
async function show(id) {
  if (id && !rowFor(id)) return;
  const turn = ++showing;
  if (current() && shown !== id && !rowFor(shown) && !stage?.aside.some((row) => row.id === shown)) retire(shown);
  shown = id;
  if (!rowFor(id)?.updateId && view === "home" && !inList()) unread.delete(id);
  drawPager();
  const holder = byId("axr-stage");
  document.title = rowFor(id)?.title ?? "Home";
  if (!id) return holder.replaceChildren();
  const held = cards.get(id);
  let card = held ?? (await fetchCard(id));
  if (turn !== showing || !rowFor(id)) return;
  if (!held) adopt(card);
  // A card read ahead or answered earlier may have been revised, or have new thread lines, since.
  else if (needsRedraw(held)) {
    const fresh = await fetchCard(id);
    if (turn !== showing || !rowFor(id) || held !== cards.get(id)) return;
    if (fresh) card = redraw(held, fresh);
  }
  // A card already there is left alone: putting it in again would reset its scroll and drop the focus in it.
  if (holder.firstElementChild !== card || holder.childElementCount > 1) {
    // Remount loads a new sandbox document; its predecessor's height and handshake do not count.
    const frame = frameOf(card);
    if (frame) {
      Object.assign(frames.get(frame), { ready: false, loads: 0, readies: 0 });
      frame.style.height = "";
    }
    holder.replaceChildren(card);
  }
  applyKey(card);
  updateControls(card);
  threadToFoot(card);
  if (held) readThread(card).catch(readFailed);
  for (const capsule of card.querySelectorAll(".capsule")) grow(capsule);
  setOff(card);
  syncAttention();
  readAhead(cardAfter(id));
}

function pageBy(by) {
  const at = stage?.cards.findIndex((card) => card.id === shown) ?? -1;
  const next = at < 0 ? undefined : stage.cards[at + by];
  if (next) show(next.id).catch(readFailed);
}

function wireCardSwipes(holder) {
  let start;
  const options = { passive: true };
  const cancel = () => {
    if (!start) return;
    const card = start.card;
    card.classList.remove("dragging");
    card.style.transform = "";
    for (const header of card.querySelectorAll(".head, .thread-head")) delete header.dataset.direction;
    start = undefined;
  };
  holder.addEventListener("touchstart", (event) => {
    cancel();
    const target = event.target;
    const card = current();
    if (!card || inList() || (!phone() && target.closest(".thread")) || event.touches.length !== 1 || target.closest("input, textarea, select, button, label, a, summary, audio, video, [contenteditable]")) return;
    for (let node = target; node && node !== holder; node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth && /^(auto|scroll)$/.test(getComputedStyle(node).overflowX)) return;
    }
    const { identifier, clientX, clientY } = event.touches[0];
    start = { identifier, x: clientX, y: clientY, card, at: event.timeStamp };
  }, options);
  holder.addEventListener("touchmove", (event) => {
    if (!start) return;
    const touch = event.touches[0];
    if (event.touches.length !== 1 || touch.identifier !== start.identifier) return cancel();
    const dx = touch.clientX - start.x, dy = Math.abs(touch.clientY - start.y);
    if (!start.dragging) {
      if (Math.max(Math.abs(dx), dy) < 10) return;
      if (Math.abs(dx) < dy * 1.5) return cancel();
      start.dragging = true;
    }
    if (!phone() || media("(prefers-reduced-motion: reduce)")) return;
    const card = start.card;
    const at = stage.cards.findIndex((one) => one.id === shown);
    const edge = dx < 0 ? at === stage.cards.length - 1 : at === 0;
    const offset = edge ? dx * .16 : dx;
    card.querySelector(onBack(card) ? ".thread-head" : ".head").dataset.direction = edge ? "End" : dx < 0 ? "Next" : "Back";
    card.classList.add("dragging");
    card.style.transform = `translateX(${offset}px) rotate(${offset / 22}deg)`;
  }, options);
  holder.addEventListener("touchcancel", cancel, options);
  holder.addEventListener("touchend", (event) => {
    const from = start;
    const transform = from?.card.style.transform;
    cancel();
    if (!from || event.touches.length || from.card !== current() || window.getSelection()?.isCollapsed === false) return;
    const touch = [...event.changedTouches].find((one) => one.identifier === from.identifier);
    if (!touch) return;
    const dx = touch.clientX - from.x, dy = touch.clientY - from.y;
    const distance = Math.abs(dx);
    const flick = distance > 30 && distance / Math.max(1, event.timeStamp - from.at) > .6;
    const by = dx < 0 ? 1 : -1;
    const at = stage.cards.findIndex((one) => one.id === shown);
    const move = distance >= Math.abs(dy) * 1.5 && (phone() ? distance > 110 || flick : distance >= 55) && stage.cards[at + by];
    if (!transform) {
      if (move) pageBy(by);
      return;
    }
    const end = move ? `translateX(${-by * 126}%) rotate(${-by * 14}deg)` : "none";
    const slide = from.card.animate([{ transform }, { transform: end }], { duration: 165, easing: "ease-out", fill: "forwards" });
    slide.onfinish = () => {
      if (move && from.card === current() && view === "home" && !inList() && rowFor(move.id)) {
        show(move.id).catch(readFailed).finally(() => slide.cancel());
      } else slide.cancel();
    };
  }, options);
}

/*
 * The list and the pager share the top bar. `listing` is what Home shows; it
 * starts as the device's last choice. A card opened from the list keeps that
 * choice and the switch reads Back to list until the list returns.
 */
const VIEW_KEY = "axr-list-view";
function savedListing() {
  try { return localStorage.getItem(VIEW_KEY) === "list"; } catch { return false; }
}
let listing = false;
let fromList = false;
let lit;
let asideOpen = false;
let scrollToAside = false;
const switchable = () => (stage?.cards.length ?? 0) > 1 || (stage?.aside.length ?? 0) > 0;
const inList = () => listing && switchable() && !sideList();
/** At 1,280px the list stays beside the card, so the list view and its switch are not needed. */
const media = (query) => Boolean(window.matchMedia) && matchMedia(query).matches;
const sideList = () => media("(min-width: 1280px)") && switchable();
/** At 1,600px the Conversation docks at the right edge instead of covering the page. */
const docked = () => media("(min-width: 1600px)");
/** From 1,280px Activity sits in the left rail under the card list while Home shows. */
const railed = () => media("(min-width: 1280px)") && view === "home";

function switchView() {
  if (fromList && !inList()) {
    listing = true;
    fromList = false;
  } else {
    listing = !listing;
    fromList = false;
    try { localStorage.setItem(VIEW_KEY, listing ? "list" : "stack"); } catch {}
  }
  if (listing) lit = shown;
  // The phone's count is the only way to the aside cards, so the list opens with them unfolded.
  if (listing && phone() && stage?.aside.length) asideOpen = true;
  drawPager(true);
}

function returnToList(next) {
  listing = true;
  fromList = false;
  lit = next;
}

function openFromList(id, away) {
  listing = false;
  fromList = true;
  lit = id;
  if (away) putAside(id, false).catch(readFailed);
  else show(id).catch(readFailed);
}

const ICON_PATHS = {
  minus: '<path d="M5 12h14"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
};
function icon(name) {
  const holder = document.createElement("template");
  holder.innerHTML = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICON_PATHS[name]}</svg>`;
  return holder.content.firstElementChild;
}

function listRow(row, away) {
  const item = el("div", `row${working(row) ? " working" : ""}${unread.has(row.id) ? " unread" : ""}${row.id === lit ? " lit" : ""}${away ? " away" : ""}`);
  item.dataset.row = row.id;
  const when = new Date(row.at).toDateString() === new Date().toDateString() ? clock(row.at) : new Date(row.at).toLocaleDateString([], { day: "numeric", month: "short" });
  const kind = row.kind ?? "decision";
  const chip = el("span", "chip", kind[0].toUpperCase() + kind.slice(1));
  chip.dataset.kind = kind;
  const open = el("button", "open",
    el("i", "new"),
    chip,
    el("span", "key", row.taskKey ?? "first mate"),
    el("span", "when", row.at ? when : ""),
    el("span", "title", row.title),
    row.model ? el("span", "model", row.model) : null);
  const dot = open.querySelector(".new");
  if (working(row) || unread.has(row.id)) {
    dot.setAttribute("role", "img");
    dot.setAttribute("aria-label", working(row) ? (row.mate ? "First mate working" : "Crewmate working") : "Unread");
  }
  open.type = "button";
  open.dataset.rowOpen = row.id;
  item.append(open);
  if (!away) {
    if (row.noteDone) {
      const done = el("button", "rowdone");
      done.type = "button";
      done.dataset.rowDone = row.id;
      done.setAttribute("aria-label", row.noteDone);
      done.append(icon("check"));
      item.append(done);
    }
    if (row.kind === "ended") return item;
    const minus = el("button", "minus");
    minus.type = "button";
    minus.dataset.rowAside = row.id;
    minus.setAttribute("aria-label", "Put aside");
    minus.append(icon("minus"));
    item.append(minus);
  }
  return item;
}

function drawList() {
  const holder = byId("axr-list");
  const rows = (stage?.cards ?? []).map((row) => listRow(row, false));
  const away = stage?.aside ?? [];
  const nodes = [...rows];
  if (away.length) {
    const fold = el("details", "fold", el("summary", "", `${away.length} put aside`), ...away.map((row) => listRow(row, true)));
    fold.open = asideOpen;
    fold.addEventListener("toggle", () => { asideOpen = fold.open; });
    nodes.push(fold);
  }
  holder.replaceChildren(...nodes);
  setOff(holder);
  if (scrollToAside) {
    scrollToAside = false;
    holder.querySelector(".fold")?.scrollIntoView?.({ block: "start" });
  }
}

let lastPager;
function drawPager(force = false) {
  const list = stage?.cards ?? [];
  const at = list.findIndex((card) => card.id === shown);
  const pager = byId("axr-pager");
  const aside = stage?.aside.length ?? 0;
  const ahead = list.findIndex((card) => unread.has(card.id));
  const onList = inList();
  const row = list[at];
  if (reviewOffer && (onList || !row || row.kind === "ended" || reviewOffer.id !== row.id || reviewOffer.version !== row.version)) say("");
  const side = sideList() && view === "home";
  if (side) lit = shown;
  const state = JSON.stringify([stage, [...unread], shown, ahead, view, onList, side, fromList, lit, asideOpen]);
  if (state === lastPager && !force) return;
  lastPager = state;
  const holder = byId("axr-stage");
  byId("axr-empty").hidden = !stage || list.length > 0 || Boolean(shown) || onList;
  pager.hidden = view !== "home" || !switchable();
  for (const button of pager.querySelectorAll("[data-page]")) button.hidden = onList || list.length < 2;
  const count = byId("axr-list-switch");
  count.textContent = onList ? `${list.length} ${list.length === 1 ? "card" : "cards"}` : at >= 0 && list.length > 1 ? `${at + 1}/${list.length}` : `${list.length}`;
  count.classList.toggle("back", fromList && !onList);
  if (aside) count.dataset.aside = String(aside);
  else delete count.dataset.aside;
  count.setAttribute("aria-label", `${fromList && !onList ? "Back to list" : onList ? "Show one card" : "Show all cards as a list"}${aside ? `, ${aside} put aside` : ""}`);
  const previous = pager.querySelector('[data-page="-1"]');
  const next = pager.querySelector('[data-page="1"]');
  previous.disabled = at <= 0;
  next.disabled = at >= list.length - 1;
  // The dot sits on the chevron that leads to the first unread card; new cards are last.
  const dot = pager.querySelector(".dot");
  (ahead >= 0 && ahead < at ? previous : next).append(dot);
  dot.hidden = ahead < 0;
  const back = document.querySelector("#axr-bar .aside");
  back.hidden = view !== "home" || !aside;
  back.textContent = `${aside} aside`;
  holder.hidden = onList;
  byId("axr-list").hidden = !onList && !side;
  root.classList.toggle("side", side);
  if (onList || side) drawList();
  holder.classList.toggle("more-before", at > 0);
  holder.classList.toggle("more-after", at >= 0 && at < list.length - 1);
  holder.classList.toggle("two-after", at >= 0 && at < list.length - 2);
  const bars = byId("axr-bars");
  bars.style.setProperty("--bar-gap", `${45 / Math.max(1, list.length)}%`);
  bars.replaceChildren(...(onList ? [] : list.map((row) => {
    const bar = el("i", working(row) ? "working" : unread.has(row.id) ? "unread" : "");
    bar.classList.toggle("here", row.id === shown);
    return bar;
  })));
  syncAttention();
  drawDeck();
}

/*
 * The phone's one bar. It reads the visible card, never owns state: the key and kind come from the
 * card's head, the thread count and its marks from the card's thread icon, put aside from its minus.
 * The card's own copies are hidden on a phone, so a press here acts through the same code.
 */
const TITLES = { tasks: "Tasks", activity: "Activity", usage: "Usage", admin: "Admin" };
function drawDeck() {
  const bar = byId("axr-bar");
  const card = view === "home" && !inList() ? current() : undefined;
  const key = byId("axr-deck-title").querySelector(".deck-key");
  const kind = byId("axr-deck-title").querySelector(".deck-kind");
  const chip = card?.querySelector(".head .chip");
  key.textContent = view !== "home" ? TITLES[view] : inList() ? "All cards" : card?.querySelector(".head .key")?.textContent ?? "";
  kind.textContent = chip?.textContent ?? "";
  kind.dataset.kind = chip?.dataset.kind ?? "";
  bar.querySelector("[data-deck-home]").hidden = view === "home";
  const opener = card?.querySelector(".thread-open");
  const shownThread = Boolean(opener) && (card.dataset.thread !== "none" || card.querySelector(":scope > [data-axr-reply]") || !card.querySelector(".work-cue")?.hidden);
  const thread = byId("axr-deck-thread");
  thread.hidden = !shownThread;
  if (shownThread) {
    // 99+ keeps the button 44px wide, so a long count never squeezes the key beside it.
    const count = Number(opener.querySelector(".n").textContent);
    thread.querySelector(".n").textContent = count > 99 ? "99+" : String(count);
    thread.classList.toggle("unread", opener.classList.contains("unread"));
    thread.classList.toggle("working", opener.classList.contains("working"));
    thread.setAttribute("aria-label", onBack(card) ? "Show card" : opener.getAttribute("aria-label"));
  }
  const minus = card?.querySelector("[data-axr-aside]");
  const aside = byId("axr-deck-aside");
  aside.hidden = !minus || minus.hidden;
  aside.disabled = off;
  const detail = byId("axr-more-detail");
  const words = [card?.querySelector(".head .model")?.textContent, card?.querySelector(".head .meta")?.textContent].filter(Boolean).join(" · ");
  detail.textContent = words;
  detail.hidden = !words;
}
let deckDrawing = false;
function redrawDeck() {
  if (deckDrawing) return;
  deckDrawing = true;
  queueMicrotask(() => {
    deckDrawing = false;
    drawDeck();
  });
}

/* More: the panel under the bar with the screens, Talk, theme and fullscreen. Back, Escape or a tap outside closes it. */
let moreFrom;
let skipPop = false;
/** Going back through history drops focus, so the element More gives it to waits for that move to end. */
let focusAfterPop;
function moreOpen() {
  return byId("axr-bar")?.classList.contains("more-open") ?? false;
}
function openMore() {
  if (!phone() || moreOpen()) return;
  moreFrom = document.activeElement;
  byId("axr-bar").classList.add("more-open");
  byId("axr-more-open").setAttribute("aria-expanded", "true");
  history.pushState({ tab: view, more: true }, "", location.href);
  (byId("axr-bar").querySelector('.strip [aria-selected="true"]') ?? byId("axr-more-open")).focus({ preventScroll: true });
  drawDeck();
}
/** `back` is false when the history entry More pushed is already gone or about to be replaced. */
function closeMore({ back = true, restore = true } = {}) {
  if (!moreOpen()) return;
  byId("axr-bar").classList.remove("more-open");
  byId("axr-more-open").setAttribute("aria-expanded", "false");
  const target = restore ? (moreFrom?.isConnected && moreFrom !== document.body ? moreFrom : byId("axr-more-open")) : undefined;
  target?.focus({ preventScroll: true });
  if (back && history.state?.more) {
    skipPop = true;
    focusAfterPop = target;
    history.back();
  }
  syncAttention();
}

/**
 * Which card to show after the list changed, as on the Mac. A draft holds
 * its place only while the card is open. An arrival waits unread, last,
 * unless its author declared it holds its place. A card that left gives the
 * stage to `departure`'s pick; several may have left at once.
 */
function nextShown({ was, known, now, shown, answering, unread, holding }) {
  if (answering) return shown;
  const forward = now.find((id) => !known.includes(id) && holding.includes(id));
  if (forward) return forward;
  if (now.includes(shown)) return shown;
  return departure(was, now, shown, unread);
}

let homeReading;
let homeDirty = false;
function readHome() {
  homeDirty = true;
  if (!homeReading) homeReading = (async () => {
    while (homeDirty) {
      homeDirty = false;
      await readHomeOnce();
    }
  })().finally(() => { homeReading = undefined; });
  return homeReading;
}

async function readHomeOnce() {
  const before = stage;
  const now = await (await get("/home")).json();
  setReach("");
  stage = now;
  const idsOf = (rows) => rows.map((card) => card.id);
  const was = before ? idsOf(before.cards) : [];
  // Without an earlier list nothing counts as new.
  const known = before ? [...was, ...idsOf(before.aside)] : idsOf(now.cards);
  const arrived = idsOf(now.cards).filter((id) => !known.includes(id));
  for (const id of arrived) unread.add(id);
  syncUnread(now);
  const prior = new Map([...(before?.cards ?? []), ...(before?.aside ?? [])].map((row) => [row.id, row]));
  const answers = [...now.cards, ...now.aside].filter((row) => {
    const was = prior.get(row.id);
    return was?.waitingAnswer && !row.waitingAnswer && row.kind !== "ended" && openingOf(was.version) === openingOf(row.version);
  });
  if (answers.length) mate?.receive();
  if (arrived.some((id) => unread.has(id)) || answers.some((row) => row.id !== shown)) mate?.notice();
  if (before && now.merged?.some((id) => !before.merged?.includes(id))) mate?.emote("celebrate");
  mate?.state(mateBusy, now.crew ?? 0);
  const answered = answers.find((row) => shown !== row.id || view !== "home" || inList() || document.hidden || (sheet.open && !docked()));
  if (answered) replyPill(answered);
  const pill = byId("axr-pill");
  if (pill && !rowFor(pill.dataset.card)) pill.remove();
  if (arrived.length && view !== "home") showPill(arrived[0]);
  const open = new Map([...now.cards, ...now.aside].map((row) => [row.id, row]));
  const replyNotice = byId("axr-reply-pill");
  if (replyNotice && !open.has(replyNotice.dataset.card)) replyNotice.remove();
  // Remove a departed form and its thread before waiting for the next card, even mid-edit.
  for (const [id, card] of cards) {
    const row = open.get(id);
    if (!row || openingOf(row.version) !== openingOf(card.dataset.axrVersion)) retire(id);
  }
  if (location.pathname.startsWith("/cards/") && !open.has(location.pathname.slice("/cards/".length)))
    history.replaceState({ tab: "home" }, "", "/");
  if (current()) updateControls(current());
  if (fromList && shown && !rowFor(shown)) returnToList(departure(was, idsOf(now.cards), shown, [...unread]));
  drawPager();
  if (sheet.open && segment === "cards" && JSON.stringify(before) !== JSON.stringify(now)) {
    for (const tile of sheet.querySelectorAll("[data-open-card]")) if (!open.has(tile.dataset.openCard)) tile.remove();
    drawConversation();
  }
  const holding = now.cards.filter((card) => card.holdsPlace).map((card) => card.id);
  const decide = () =>
    nextShown({ was, known, now: idsOf(now.cards), shown, answering: Boolean(shown) && busyWith(shown), unread: [...unread], holding });
  const stale = (id) => !cards.has(id) || (id === shown && needsRedraw(cards.get(id)));

  let next = decide();
  const fetched = next && stale(next) ? await fetchCard(next) : undefined;
  // The person may have started answering while that card was read.
  next = decide();
  if (fetched && fetched.dataset.axrId === next && stale(next)) {
    if (cards.has(next)) settle(cards.get(next), fetched);
    else adopt(fetched);
  }
  // The card head's task key follows the board, which a push may change with no card change.
  const drawnCard = current();
  if (drawnCard) applyKey(drawnCard);

  const holder = byId("axr-stage");
  if (next !== shown || (current() ?? null) !== holder.firstElementChild) {
    await show(next);
    if (arrived.includes(next)) current()?.classList.add("fresh");
  } else drawPager();
  const active = current();
  const row = rowFor(shown);
  if (active && row) {
    if (answers.some((one) => one.id === shown) || (row.updateId && row.updateId !== active.querySelector(".thread-list").dataset.update))
      await readThread(active);
    syncAttention();
  }
}

function showPill(id) {
  byId("axr-pill")?.remove();
  const pill = el("button", "pill", "New card");
  pill.type = "button";
  pill.id = "axr-pill";
  pill.dataset.card = id;
  pill.addEventListener("click", () => {
    listing = false;
    fromList = false;
    openTab("home");
    show(id).catch(readFailed);
  });
  root.append(pill);
}

async function saveSecrets(card, button) {
  const fields = secretInputs(card);
  const actions = () => card.querySelector(":scope > .actions");
  actions().querySelector(".keep-refusal")?.remove();
  const refuse = (words) => {
    const line = el("p", "keep-refusal", words);
    line.setAttribute("role", "alert");
    actions().prepend(line);
    line.scrollIntoView({ block: "nearest" });
  };
  const missing = fields.find((field) => !field.value);
  if (missing || !fields.length) {
    refuse("Fill in each secret before saving.");
    missing?.focus();
    return;
  }
  for (const field of fields) field.readOnly = true;
  const result = await post(`/cards/${encodeURIComponent(card.dataset.axrId)}/keep`, {
    pass: button.dataset.axrKeep,
    version: card.dataset.axrVersion,
    values: fields.map((field) => ({ field: field.dataset.axrSecret, value: secretValue(field) })),
  }).catch((error) => ({ kept: false, words: error.message }));
  for (const field of fields) field.readOnly = false;
  if (!result.kept) {
    refuse(result.words || "Could not save to Secrets on the Mac.");
    // Release the press guard as soon as the refusal shows. A slow refresh must not swallow Don’t save.
    void readHome().catch(readFailed);
    return;
  }
  fields.forEach(clearSecret);
  say(fields.length === 1 ? "Secret saved" : "Secrets saved", true);
  await readHome();
}

async function press(card, button) {
  if (off || card.dataset.pressing || card !== current() || !onStage(card) || needsRedraw(card)) return;
  card.dataset.pressing = "yes";
  try {
    if (button.hasAttribute("data-axr-keep")) {
      if (onBack(card)) return setThread(card, "closed");
      return await saveSecrets(card, button);
    }
    const reply = card.querySelector("[data-axr-reply]");
    const done = button.hasAttribute("data-axr-done");
    const frame = frameOf(card);
    // A framed body is read afresh at the tap, so a field its script just filled is sent as it is now.
    const collected = frame ? await collect(frame) : undefined;
    if (frame && (card !== current() || !onStage(card) || needsRedraw(card))) return;
    const { pairs, missing } = frame ? summarize(collected.reading?.fields ?? []) : answers(card.querySelector(".body"));
    if (button.hasAttribute("data-axr-default") && missing.length) {
      // The questions live on the front, not the thread side.
      if (onBack(card)) setThread(card, "closed");
      return say(`${MISSING} ${missing.join(", ")}`, false, rowFor(shown));
    }
    if (reply && attachedTo(reply).length) return say("Send your files first: a press carries words only.");
    if (button.matches(".danger, .declines") && !confirm(`${button.textContent}?`)) return;
    const words = textOf(reply);
    if (words) pairs.push(["anything_else", words]);
    const id = card.dataset.axrId;
    const path = `/cards/${encodeURIComponent(id)}`;
    const settings = frame ? { staged: collected.reading?.staged ?? [], reading: collected.how } : {};
    const answer = done
      ? await submit(`${path}/done`, { version: card.dataset.axrVersion, text: words }, id)
      : await submit(`${path}/act`, { action: button.dataset.axrAct, version: card.dataset.axrVersion, answers: pairs, ...settings }, id);
    if (!answer) return;
    say(answer.window ?? `Pressed: ${button.textContent}`, true);
    secretInputs(card).forEach(clearSecret);
    cards.delete(id);
    touched.delete(id);
    // The list read below only confirms the move; the person already sees the next card.
    const ahead = cardAfter(id);
    if (fromList && id === shown) {
      stage = { ...stage, cards: stage.cards.filter((one) => one.id !== id) };
      returnToList(ahead);
      drawPager();
    } else if (ahead && id === shown) {
      await readingAhead.get(ahead);
      if (id === shown && cards.has(ahead)) {
        stage = { ...stage, cards: stage.cards.filter((one) => one.id !== id) };
        await show(ahead);
      }
    }
    await readHome();
  } catch (error) {
    readFailed(error);
  } finally {
    delete card.dataset.pressing;
  }
}

async function doneFromList(id) {
  const row = rowFor(id);
  if (!row?.noteDone || off) return;
  if (!await submit(`/cards/${encodeURIComponent(id)}/done`, { version: row.version, text: "" }, id)) return;
  say(`Pressed: ${row.noteDone}`, true);
  await readHome().catch(readFailed);
}

async function putAside(id, aside) {
  const row = (aside ? stage?.cards : stage?.aside)?.find((one) => one.id === id);
  if (!row || off) return;
  try {
    if (!await submit(`/cards/${encodeURIComponent(id)}/aside`, { aside, version: row.version }, id)) return;
    if (aside && id === shown && rowFor(id)) {
      const at = stage.cards.findIndex((card) => card.id === id);
      const rest = stage.cards.filter((card) => card.id !== id);
      const next = departure(stage.cards.map((card) => card.id), rest.map((card) => card.id), id, [...unread]);
      stage = { ...stage, cards: rest, aside: [stage.cards[at], ...stage.aside] };
      if (fromList) returnToList(next);
      await show(next);
    }
    await readHome();
    if (!aside) {
      await show(id);
      drawPager(true);
    }
  } catch (failure) {
    readFailed(failure);
  }
}

/* ---------- the first mate ---------- */

let sheet;
let segment = "all";
const rounds = new Map();
let more = false;
let reading = false;
let conversationPages = 1;
let conversationRevision = 0;
let scrollConversationToEnd = false;

// The phone scrolls messages and the composer together. Only the history can be morphed:
// replacing the composer with it would discard the draft, files and selection.
const talkScroller = () => sheet.querySelector(phone() ? ".conversation-scroll" : ".sheet-body");
function placeComposer() {
  const foot = byId("axr-foot");
  if (phone()) sheet.querySelector(".conversation-scroll").append(foot);
  else sheet.before(foot);
  byId("axr-talk").hidden = !phone() && !serverTalk.length && !pendingTalk.length;
  grow(byId("axr-message"));
}
function showConversationStatus() {
  const status = byId("axr-status");
  if (phone() && sheet.open) sheet.querySelector(".segments").after(status);
  else byId("axr-bar").append(status);
}

async function readConversationHTML(keepPlace = false, toEnd = false) {
  const box = sheet.querySelector(".sheet-body");
  const scroll = talkScroller();
  // Keep conversation fetches on their own replace queue so opens and tab switches cancel stale fetches instead of resolving early behind document.body.
  box.setAttribute("hx-sync", "this:replace");
  const revision = ++conversationRevision;
  const activeSegment = segment;
  if (toEnd) scrollConversationToEnd = true;
  const fromEnd = scroll.scrollHeight - scroll.scrollTop;
  const atEnd = fromEnd - scroll.clientHeight < 40;
  await htmx.ajax("GET", `/fragments/conversation?segment=${activeSegment}&pages=${conversationPages}`, { source: box, target: box, swap: "innerMorph" });
  if (revision !== conversationRevision) return;
  more = box.querySelector("[data-cv-more]")?.dataset.cvMore === "true";
  const goEnd = scrollConversationToEnd || (!keepPlace && atEnd);
  scrollConversationToEnd = false;
  // Cards reads older rows in below Waiting on you, so holding the distance from the end would scroll that group away.
  if (goEnd) scroll.scrollTop = scroll.scrollHeight;
  else if (keepPlace && activeSegment === "all") scroll.scrollTop = scroll.scrollHeight - fromEnd;
}

let talkMarkup;
let talkRevision = 0;
let serverTalk = [];
let pendingTalk = [];
const roundKey = (round) => round.dataset.talkId || round.innerHTML;

function renderTalk() {
  const pending = pendingTalk.map(({ words, accepted }) => el("span", "talk-round pending",
    el("span", "you", el("span", "", words)),
    el("span", "mate", mark(true), el("span", "text quiet", accepted ? "Waiting for reply…" : "Sending…")),
  ));
  const rounds = [...serverTalk.map((round) => round.cloneNode(true)), ...pending].slice(-2);
  const latest = rounds.at(-1);
  const preview = latest?.querySelector(pending.length ? ".you" : ".mate") ?? latest?.querySelector(".you");
  byId("axr-talk-preview").replaceChildren(...(preview ? [preview.cloneNode(true)] : []));
  byId("axr-talk-rounds").replaceChildren(...rounds);
  const sending = byId("axr-sending");
  sending.replaceChildren(...pending.map((round) => round.cloneNode(true)));
  if (pending.length && sheet.open && phone()) talkScroller().scrollTop = talkScroller().scrollHeight;
  byId("axr-talk").hidden = !rounds.length && !phone();
}

/** `heard` is how the Mac's own round will read, which may differ from the bubble shown meanwhile. */
function optimisticTalk(words, heard) {
  const pending = { words, heard, accepted: false, seen: new Set(serverTalk.map(roundKey)) };
  pendingTalk.push(pending);
  renderTalk();
  return pending;
}

function applyTalk(html) {
  if (html === talkMarkup) return;
  const fragment = document.createElement("template");
  fragment.innerHTML = html;
  if (!fragment.content.querySelector("[data-talk-count]")) return;
  talkMarkup = html;
  const busy = fragment.content.querySelector("[data-talk-busy]").dataset.talkBusy === "true";
  if (busy !== mateBusy) {
    mateBusy = busy;
    mate?.state(busy, stage?.crew ?? 0);
    drawPager(true);
  }
  serverTalk = [...fragment.content.querySelectorAll(".talk-round")];
  // The same words may have been sent before; only a new server round acknowledges a pending send.
  const matched = new Set();
  pendingTalk = pendingTalk.filter((pending) => {
    const round = serverTalk.find((round) => !matched.has(round) && !pending.seen.has(roundKey(round)) &&
      round.querySelector(".you").textContent === pending.heard);
    if (!round) return true;
    matched.add(round);
    return false;
  });
  renderTalk();
  if (sheet.open) readRounds().catch(readFailed);
}

async function readTalk() {
  const revision = ++talkRevision;
  const html = await (await get("/talk/fragment")).text();
  if (revision === talkRevision) applyTalk(html);
}

async function readRounds(before, toEnd = false) {
  if (window.htmx) {
    if (before) conversationPages++;
    await readConversationHTML(Boolean(before), toEnd);
    return;
  }
  const query = before ? `?at=${before.at}&id=${encodeURIComponent(before.id)}` : "";
  const answer = await (await get(`/conversation${query}`)).json();
  // Only the first and the older pages say whether anything lies further back.
  if (before || !rounds.size) more = answer.more;
  for (const round of answer.rounds) rounds.set(round.id, round);
  drawConversation(before !== undefined, toEnd);
}

const newestFirst = () => [...rounds.values()].sort((a, b) => b.at - a.at);
const chipFor = (card) => el("span", "chip", card.presentation);
function tile(card, tag = "div") {
  return el(tag, "tile", chipFor(card), el("span", "title", card.title), el("span", "key", card.taskKey ?? ""));
}
const bubble = (words) => el("div", "you", el("span", "", words || "Attachment"));
const answerLine = (text, problem) =>
  el("div", problem ? "mate problem" : "mate", mark(false), el("span", "text", text));

function everything() {
  const parts = [];
  let lastDay = "";
  let lastTime = "";
  for (const round of newestFirst().reverse()) {
    if (day(round.at) !== lastDay) parts.push(el("div", "day", (lastDay = day(round.at))));
    const time = clock(round.at);
    const block = el("div", "round-block", time !== lastTime ? el("div", "time", time) : "");
    lastTime = time;
    if (round.kind === "message") {
      block.append(bubble(round.words ?? round.you));
      if (round.reply) block.append(answerLine(round.reply.words ?? round.reply.text, round.reply.problem));
    } else if (round.kind === "choice") {
      block.append(tile(round.card), bubble(`Chose “${round.label}”`));
    } else if (round.kind === "reply") {
      block.append(tile(round.card), bubble(round.words ?? round.you));
      if (round.answer) block.append(answerLine(round.answer.text));
      if (round.reply) block.append(answerLine(round.reply.words ?? round.reply.text, round.reply.problem));
    }
    parts.push(block);
  }
  return parts;
}

function cardsView() {
  const waiting = [...(stage?.cards ?? []), ...(stage?.aside ?? [])].sort((a, b) => a.at - b.at);
  const parts = [el("div", "group", el("h2", "", `Waiting on you · ${waiting.length}`))];
  for (const card of waiting) {
    const button = el("button", "tile", el("span", "title", card.title), el("span", "age", age(card.at)));
    button.type = "button";
    button.dataset.openCard = card.id;
    parts.push(button);
  }
  const seen = new Set(waiting.map((card) => card.id));
  const answered = [];
  for (const round of newestFirst()) {
    if (round.kind === "message" || seen.has(round.card.id)) continue;
    seen.add(round.card.id);
    const words = round.kind === "choice" ? `You chose “${round.label}”` : `You replied “${round.you}”`;
    answered.unshift(tile(round.card), el("p", "answered", `${words} · ${day(round.at)} ${clock(round.at)}`));
  }
  if (answered.length) parts.push(el("div", "group", el("h2", "", "Answered")), ...answered);
  return parts;
}

function drawConversation(keepPlace, toEnd = false) {
  if (window.htmx) return readConversationHTML(Boolean(keepPlace), toEnd).catch(readFailed);
  const box = sheet.querySelector(".sheet-body");
  const scroll = talkScroller();
  if (toEnd) scrollConversationToEnd = true;
  const fromEnd = scroll.scrollHeight - scroll.scrollTop;
  const atEnd = fromEnd - scroll.clientHeight < 40;
  box.replaceChildren(...(segment === "all" ? everything() : cardsView()));
  if (!box.childNodes.length) box.append(el("p", "empty", "Nothing said yet."));
  const goEnd = scrollConversationToEnd || (!keepPlace && atEnd);
  scrollConversationToEnd = false;
  if (goEnd) scroll.scrollTop = scroll.scrollHeight;
  else if (keepPlace && segment === "all") scroll.scrollTop = scroll.scrollHeight - fromEnd;
}

async function earlier() {
  const box = sheet.querySelector(".sheet-body");
  const oldest = window.htmx ? { at: 1, id: "older" } : newestFirst().at(-1);
  if (talkScroller().scrollTop >= 40 || !more || reading || !oldest) return;
  reading = true;
  const line = el("p", "time", "Reading earlier rounds…");
  box.prepend(line);
  try {
    await readRounds({ at: oldest.at, id: oldest.id });
  } catch (failure) {
    line.remove();
    readFailed(failure);
  }
  reading = false;
}

async function openConversation() {
  closeMore({ restore: false });
  conversationPages = 1;
  if (docked()) {
    if (!sheet.open) sheet.show();
    sheet.classList.add("dock");
    document.body.classList.add("docked");
  } else sheet.showModal();
  showConversationStatus();
  syncAttention();
  if (phone()) grow(byId("axr-message"));
  try {
    await readRounds(undefined, true);
    if (segment === "all" && !document.hidden) clearAlerts?.(null, true);
  } catch (failure) {
    sheet.close();
    readFailed(failure);
  }
}

/* ---------- Tasks and Activity ---------- */

let view = "home";
const LANES = [
  ["waiting", "Waiting on you"],
  ["working", "Working"],
  ["queued", "Queued"],
  ["backlog", "Backlog"],
  ["done", "Done"],
];
const FOLDED = new Set(["backlog", "done"]);
const unfolded = new Set();

async function readTasks() {
  if (window.htmx) {
    const target = document.querySelector('[data-view="tasks"]');
    const open = new Set([...target.querySelectorAll("details[open]")].map((detail) => detail.id));
    await htmx.ajax("GET", "/fragments/tasks", { target, swap: "innerMorph" });
    for (const detail of target.querySelectorAll("details")) detail.open = open.has(detail.id);
    return;
  }
  const tasks = await (await get("/tasks")).json();
  const groups = LANES.flatMap(([lane, label]) => {
    const rows = tasks.filter((task) => task.lane === lane);
    if (!rows.length) return [];
    const group = el(FOLDED.has(lane) ? "details" : "section", "group");
    group.append(el(FOLDED.has(lane) ? "summary" : "h2", "", `${label} · ${rows.length}`));
    if (FOLDED.has(lane)) {
      group.open = unfolded.has(lane);
      group.addEventListener("toggle", () => unfolded[group.open ? "add" : "delete"](lane));
    }
    for (const task of rows) {
      const row = el(
        "button",
        `task ${lane}`,
        el("i"),
        el("span", "key", task.key),
        el("span", "", task.title),
        el("span", "project", [task.project, task.model].filter(Boolean).join(" · ")),
      );
      row.type = "button";
      row.dataset.task = task.key;
      group.append(row);
    }
    return [group];
  });
  document.querySelector('[data-view="tasks"]').replaceChildren(...(groups.length ? groups : [el("p", "empty", "No tasks yet")]));
}

// Activity reads like a log: newest at the bottom, shown there on opening and kept there while new lines arrive.
async function readActivity(toEnd = false) {
  const rail = railed() ? document.querySelector('[data-view="activity"]') : null;
  const page = document.documentElement;
  const atEnd = toEnd || (rail ? rail.scrollHeight - rail.scrollTop - rail.clientHeight < 40 : page.scrollHeight - scrollY - innerHeight < 40);
  await drawActivity();
  if (!atEnd) return;
  if (rail) rail.scrollTop = rail.scrollHeight;
  else scrollTo(0, page.scrollHeight);
}

async function drawActivity() {
  if (window.htmx) return htmx.ajax("GET", "/fragments/activity", { target: document.querySelector('[data-view="activity"]'), swap: "innerMorph" });
  const lines = await (await get("/activity")).json();
  const rows = lines.toReversed().map((line) =>
    el(
      "div",
      `event ${line.kind}`,
      el("i"),
      el("span", "", line.taskKey ? el("span", "key", line.taskKey) : "", line.text),
      el("span", "age", age(line.at)),
    ),
  );
  document.querySelector('[data-view="activity"]').replaceChildren(...(rows.length ? rows : [el("p", "empty", "No activity yet")]));
}

async function openRecord(key) {
  if (window.htmx) {
    const record = byId("axr-record");
    record.dataset.key = key;
    await htmx.ajax("GET", `/fragments/tasks/${encodeURIComponent(key)}`, { target: record.querySelector(".sheet-body"), swap: "innerMorph" });
    if (!record.open) record.showModal();
    syncAttention();
    return;
  }
  const record = byId("axr-record");
  record.querySelector(".sheet-body").innerHTML = await (await get(`/fragments/tasks/${encodeURIComponent(key)}`)).text();
  record.showModal();
  syncAttention();
}

/* Admin requests: the list, and the count on the tab. Words are set as text; the server draws the buttons. */
async function readAdminCount() {
  const badge = byId("axr-admin-count");
  if (!badge) return;
  const { count } = await (await get("/admin/count")).json();
  badge.textContent = count > 99 ? "99+" : String(count ?? "");
  badge.hidden = !count;
  byId("axr-more-open").querySelector(".dot").hidden = !count;
  byId("axr-more-open").setAttribute("aria-label", count ? `More, ${count} admin ${count === 1 ? "request waits" : "requests wait"}` : "More");
}
async function readAdmin() {
  await htmx.ajax("GET", "/fragments/admin", { target: document.querySelector('[data-view="admin"]'), swap: "innerMorph" });
  await readAdminCount();
}
async function decideAdmin(button) {
  const buttons = document.querySelectorAll("[data-admin-id]");
  for (const one of buttons) one.disabled = true;
  if (await submit(`/admin/requests/${button.dataset.adminId}/${button.dataset.admin}`, { digest: button.dataset.digest }))
    say(button.dataset.admin === "approve" ? "Approved. It runs now." : "Refused.", true);
  await readAdmin().catch(readFailed);
}

async function readUsage() {
  await htmx.ajax("GET", "/fragments/usage", { target: document.querySelector('[data-view="usage"]'), swap: "innerMorph" });
}

const READ = { tasks: readTasks, activity: readActivity, usage: readUsage, admin: readAdmin };

/** Shows the main for the current tab; on a wide Home, Activity stays up in the rail. */
function showViews() {
  const rail = railed();
  root.classList.toggle("railed", rail);
  for (const main of document.querySelectorAll("[data-view]")) main.hidden = main.dataset.view !== view && !(rail && main.dataset.view === "activity");
}

function openTab(name, changeHistory = true) {
  view = name;
  const path = name === "home" ? "/" : `/${name}`;
  if (changeHistory && location.pathname !== path) history.pushState({ tab: name }, "", path);
  for (const tab of document.querySelectorAll("[data-tab]")) tab.setAttribute("aria-selected", String(tab.dataset.tab === name));
  showViews();
  if (name === "home") byId("axr-pill")?.remove();
  drawPager();
  say("");
  (name === "admin" || name === "usage" || !railed() ? READ[name] : readActivity)?.(true)?.catch(readFailed);
}

/* ---------- resizable panels (desktop frame) ---------- */

const SIZES_KEY = "axr-panel-sizes";
const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));

/**
 * Each handle drags one size: the left rail, the card list's share of that rail, the message
 * box's height, the docked conversation. The sizes are CSS variables on the page, kept in
 * localStorage so a reload keeps them; a window narrower than the desktop frame ignores them.
 */

function wirePanels() {
  const saved = (() => { try { return JSON.parse(localStorage.getItem(SIZES_KEY)) ?? {}; } catch { return {}; } })();
  const apply = (name, value) => {
    const css = document.documentElement.style;
    if (name === "rail") css.setProperty("--rail-w", `${value}px`);
    if (name === "dock") css.setProperty("--dock-w", `${value}px`);
    if (name === "lists") { css.setProperty("--list-a", `${value}fr`); css.setProperty("--list-b", `${100 - value}fr`); };
    if (name === "msg") css.setProperty("--msg-h", `${value}px`);
  };
  for (const [name, value] of Object.entries(saved)) if (typeof value === "number") apply(name, value);
  const remember = (name, value) => {
    apply(name, value);
    saved[name] = value;
    try { localStorage.setItem(SIZES_KEY, JSON.stringify(saved)); } catch {}
  };
  // The two shared grid rows, in pixels: the card list and Activity split their sum.
  const rows = () => getComputedStyle(root).gridTemplateRows.split(" ").slice(3, 5).map(parseFloat);
  const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
  // For each handle: how a pointer or key position becomes a size, and the size it has now.
  const handles = {
    rail: { cls: "col rail", label: "Resize the left panels", now: () => parseFloat(getComputedStyle(root).gridTemplateColumns), set: (x) => clamp(Math.round(x), 220, innerWidth * 0.4), pos: (event) => event.clientX, sign: 1, vertical: false },
    lists: { cls: "row lists", label: "Resize Cards and Activity", now: () => { const [list, activity] = rows(); return list / (list + activity) * 100; }, set: (percent) => clamp(Math.round(percent), 15, 85), pos: (event) => event.clientY, sign: 1, scale: () => 100 / rows().reduce((a, b) => a + b), vertical: true },
    msg: { cls: "row msg", label: "Resize the message box", now: () => rect("#axr-message textarea").height, set: (px) => clamp(Math.round(px), 60, innerHeight * 0.5), pos: (event) => event.clientY, sign: -1, vertical: true },
    dock: { cls: "col dock", label: "Resize the conversation", now: () => rect("#axr-sheet").width, set: (px) => clamp(Math.round(px), 260, innerWidth * 0.5), pos: (event) => event.clientX, sign: -1, vertical: false },
  };
  for (const [name, handle] of Object.entries(handles)) {
    const bar = el("div", `split ${handle.cls}`);
    bar.setAttribute("role", "separator");
    bar.setAttribute("aria-orientation", handle.vertical ? "horizontal" : "vertical");
    bar.setAttribute("aria-label", handle.label);
    bar.tabIndex = 0;
    bar.dataset.split = name;
    let grab;
    bar.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      bar.setPointerCapture(event.pointerId);
      // The size moves by how far the pointer moved, so grabbing the handle off its edge does not jump.
      grab = { from: handle.pos(event), size: handle.now(), scale: handle.scale?.() ?? 1 };
      bar.classList.add("drag");
      document.body.classList.add("drag-split");
    });
    bar.addEventListener("pointermove", (event) => {
      if (bar.classList.contains("drag")) remember(name, handle.set(grab.size + (handle.pos(event) - grab.from) * handle.sign * grab.scale));
    });
    const stop = () => { bar.classList.remove("drag"); document.body.classList.remove("drag-split"); };
    bar.addEventListener("pointerup", stop);
    bar.addEventListener("pointercancel", stop);
    // Arrow keys nudge a handle by 20px (or 5 percent); Home puts the panel back to its first size.
    bar.addEventListener("keydown", (event) => {
      if (event.key === "Home") {
        event.preventDefault();
        delete saved[name];
        document.documentElement.style.removeProperty("--list-b");
        document.documentElement.style.removeProperty({ rail: "--rail-w", dock: "--dock-w", lists: "--list-a", msg: "--msg-h" }[name]);
        try { localStorage.setItem(SIZES_KEY, JSON.stringify(saved)); } catch {}
        return;
      }
      const grow = { rail: "ArrowRight", dock: "ArrowLeft", lists: "ArrowDown", msg: "ArrowUp" }[name];
      const shrink = { rail: "ArrowLeft", dock: "ArrowRight", lists: "ArrowUp", msg: "ArrowDown" }[name];
      if (event.key !== grow && event.key !== shrink) return;
      event.preventDefault();
      const step = name === "lists" ? 5 : 20;
      remember(name, handle.set(handle.now() + (event.key === grow ? step : -step)));
    });
    root.append(bar);
  }
}

/* ---------- new page code ---------- */

const RETURN = "axr-return";

/** Words, attachments, picks, a press under way or a sheet open: reloading now would lose or interrupt them. */
function inUse() {
  const capsules = [...cards.values()].map((card) => card.querySelector("[data-axr-reply]")).filter(Boolean);
  capsules.push(document.querySelector("#axr-message"));
  const cardOpen = current();
  return (
    capsules.some((capsule) => capsule && (textOf(capsule) || attachedTo(capsule).length)) ||
    touched.size > 0 || Boolean(byId("axr-foot").querySelector(".saved-draft")) ||
    pendingTalk.length > 0 ||
    [...cards.values()].some((card) => card.dataset.pressing || hasSecrets(card) || card.contains(document.activeElement) && typingInBody(card)) ||
    (sheet.open && !docked()) || byId("axr-notifications")?.open ||
    byId("axr-record").open ||
    onBack(cardOpen)
  );
}

/** The tab is the address; the card, the list mode and where it was scrolled go through the reload. */
function keepPlace() {
  try {
    sessionStorage.setItem(RETURN, JSON.stringify({
      shown, listing, fromList, lit, y: scrollY,
      cardTop: current()?.scrollTop ?? 0,
      body: current()?.querySelector(".body")?.scrollTop ?? 0,
    }));
  } catch {}
}

async function returnToPlace() {
  let kept;
  try {
    kept = JSON.parse(sessionStorage.getItem(RETURN) ?? "null");
    sessionStorage.removeItem(RETURN);
  } catch {}
  if (!kept) return;
  const rows = [...(stage?.cards ?? []), ...(stage?.aside ?? [])];
  if (kept.listing !== undefined) listing = kept.listing && !location.pathname.startsWith("/cards/");
  fromList = Boolean(kept.fromList);
  if (kept.lit && rows.some((row) => row.id === kept.lit)) lit = kept.lit;
  if (kept.shown && kept.shown !== shown && stage?.cards.some((row) => row.id === kept.shown)) await show(kept.shown);
  drawPager(true);
  // The page is still settling (notices, fonts, the card's own reads) and moves what was just restored, so the
  // place is set again each frame for a second, until the person scrolls.
  let moved = false;
  for (const name of ["wheel", "touchstart", "keydown", "pointerdown"]) addEventListener(name, () => { moved = true; }, { once: true, passive: true, capture: true });
  const until = performance.now() + 1000;
  const set = () => {
    if (moved) return;
    const body = current()?.querySelector(".body");
    if (current() && kept.cardTop !== undefined) current().scrollTop = kept.cardTop;
    if (body && body.scrollTop !== kept.body) body.scrollTop = kept.body;
    if (Math.abs(scrollY - kept.y) > 1) scrollTo(0, kept.y);
    if (performance.now() < until) requestAnimationFrame(set);
  };
  set();
}

let swapping;
/** New page code reloads the page once nothing on it would be lost, back where it was. */
function swapWhenIdle(code) {
  if (swapping) return;
  try {
    if (sessionStorage.getItem("axr-swapped") === code) return;
  } catch {}
  swapping = setInterval(() => {
    if (inUse()) return;
    clearInterval(swapping);
    try { sessionStorage.setItem("axr-swapped", code); } catch {}
    keepPlace();
    location.reload();
  }, 500);
}

/* ---------- wiring ---------- */

if (root) {
  sheet = byId("axr-sheet");
  if (phone()) placeComposer();
  window.matchMedia?.("(width < 720px)").addEventListener("change", () => {
    closeMore({ restore: false });
    placeComposer();
    showConversationStatus();
    drawPager(true);
    if (sheet.open) talkScroller().scrollTop = talkScroller().scrollHeight;
  });
  wirePanels();
  // Before the card's own Escape: it closes More first.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !moreOpen()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    closeMore();
  }, true);
  if (window.MutationObserver)
    new MutationObserver(redrawDeck).observe(byId("axr-stage"), { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "data-thread", "hidden", "disabled", "aria-label"] });
  // The thread's pinned icon sits just under the sticky top bar, whose height changes with its notices.
  const bar = byId("axr-bar");
  if (window.ResizeObserver) {
    const status = byId("axr-status");
    const sizes = new ResizeObserver(() => {
      document.documentElement.style.setProperty("--bar-h", `${bar.offsetHeight}px`);
      document.documentElement.style.setProperty("--status-h", `${status.offsetHeight}px`);
    });
    sizes.observe(bar);
    sizes.observe(status);
  }
  const fullscreen = byId("axr-fullscreen");
  const standalone = window.matchMedia && (matchMedia("(display-mode: standalone)").matches || matchMedia("(display-mode: fullscreen)").matches) || navigator.standalone;
  fullscreen.hidden = !document.fullscreenEnabled || standalone;
  document.addEventListener("fullscreenchange", () => {
    fullscreen.setAttribute("aria-label", document.fullscreenElement ? "Exit fullscreen" : "Enter fullscreen");
    fullscreen.textContent = document.fullscreenElement ? "⤡" : "⛶";
  });
  const target = new URLSearchParams(location.search);
  clearAlerts = window.axrNotifications?.({ get, post, open: (notice) => openNotice(notice).catch(readFailed) });
  byId("axr-notifications")?.addEventListener("close", () => syncAttention());
  stage = JSON.parse(root.dataset.stage);
  if (window.IntersectionObserver) mate = window.axrFirstMate?.(root);
  mate?.state(mateBusy, stage?.crew ?? 0);
  if (stage) syncUnread(stage);
  const first = byId("axr-stage").querySelector(".card");
  if (first) {
    adopt(first);
    shown = first.dataset.axrId;
    readAhead(cardAfter(shown));
  }
  // A link to one card shows that card.
  listing = savedListing() && !location.pathname.startsWith("/cards/") && !target.has("card");
  lit = shown;
  drawPager();
  window.matchMedia?.("(min-width: 1280px)").addEventListener("change", () => {
    showViews();
    if (railed()) readActivity(true).catch(readFailed);
    drawPager(true);
  });
  showViews();
  if (railed()) readActivity(true).catch(readFailed);
  byId("axr-record").addEventListener("close", () => syncAttention());
  sheet.addEventListener("close", () => {
    showConversationStatus();
    syncAttention();
    sheet.classList.remove("dock");
    document.body.classList.remove("docked");
  });
  // On a window wide enough to dock it, the conversation is there from the start; Done closes it.
  if (target.has("talk")) openNotice({ kind: "talk", id: target.get("talk") }).catch(readFailed);
  else if (docked() && stage) openConversation();
  wireCardSwipes(document.querySelector('[data-view="home"]'));
  if (!stage) setReach(CLOSED);
  if (target.has("card") || target.has("talk")) {
    if (first && target.get("card") === shown && target.has("reply") &&
        (!target.has("life") || target.get("life") === openingOf(versionIn(shown)))) setThread(first, "open");
    history.replaceState({ tab: "home" }, "", "/");
  } else returnToPlace().catch(readFailed);
  window.addEventListener("message", frameMessage);
  window.addEventListener("popstate", () => {
    if (skipPop) {
      skipPop = false;
      const target = focusAfterPop;
      focusAfterPop = undefined;
      // The browser clears focus a few milliseconds after this event, so ask again over the next frames.
      let frames = 3;
      const restore = () => {
        target?.focus({ preventScroll: true });
        if (--frames) requestAnimationFrame(restore);
      };
      requestAnimationFrame(restore);
      return;
    }
    if (moreOpen()) return closeMore({ back: false });
    openTab(["/tasks", "/activity", "/usage", "/admin"].includes(location.pathname) ? location.pathname.slice(1) : "home", false);
  });
  if (["/tasks", "/activity", "/usage", "/admin"].includes(location.pathname)) openTab(location.pathname.slice(1), false);
  // The cursor left a body field: a revision it held back draws now.
  root.addEventListener("focusout", () => {
    if (!waitingOnField) return;
    setTimeout(() => {
      const card = current();
      if (card && typingInBody(card)) return;
      waitingOnField = false;
      readHome().catch(readFailed);
    });
  });
  root.addEventListener("beforeinput", (event) => {
    const field = event.target;
    if (!field.matches("[data-axr-secret]")) return;
    // Native undo and drag-and-drop only know the single-line representation.
    if (["historyUndo", "historyRedo", "insertFromDrop"].includes(event.inputType)) return event.preventDefault();
    const old = multiline.get(field);
    if (old) old.start = field.selectionStart;
  });
  root.addEventListener("input", (event) => {
    if (event.target.matches("[data-axr-secret]")) return editSecret(event.target);
    const capsule = event.target.closest(".capsule");
    if (capsule && event.target.type === "file") return;
    if (capsule) return grow(capsule);
    const card = event.target.closest(".card");
    if (!card) return;
    touched.add(card.dataset.axrId);
    drawFooter(card);
  });

  root.addEventListener("change", (event) => {
    if (event.target.matches("[data-axr-secret]")) return;
    const capsule = event.target.closest(".capsule");
    if (capsule) {
      if (event.target.type !== "file") return;
      const files = [...event.target.files];
      event.target.value = "";
      return attach(capsule, files).catch(() => say("That file could not be read."));
    }
    const card = event.target.closest(".card");
    if (!card) return;
    touched.add(card.dataset.axrId);
    showWritten(card.querySelector(".body"));
    drawFooter(card);
    if (byId("axr-status").textContent.startsWith(MISSING)) say("");
  });

  // Pasted pictures arrive as clipboard files, never through the file input; pasted words are left to the field.
  root.addEventListener("paste", (event) => {
    if (event.target.matches?.("[data-axr-secret]")) return pasteSecret(event);
    const capsule = event.target.closest?.(".capsule");
    const files = [...(event.clipboardData?.files ?? [])];
    if (!capsule || !files.length) return;
    event.preventDefault();
    attach(capsule, files).catch(() => say("That file could not be read."));
  });

  // The Mac's key for the card's thread, Command or Control with backslash; Escape also turns the card face up.
  document.addEventListener("keydown", (event) => {
    const card = view === "home" && !inList() ? current() : undefined;
    if (!card || (card.dataset.thread === "none" && !phone()) || sheet.open && !docked() || byId("axr-record").open) return;
    const toggle = (event.metaKey || event.ctrlKey) && event.key === "\\";
    if (toggle || (event.key === "Escape" && onBack(card))) {
      event.preventDefault();
      event.stopPropagation();
      setThread(card, threadShown(card) ? "closed" : "open");
    }
  }, true);
  root.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing && event.target.matches("[data-axr-secret]")) {
      event.preventDefault();
      const card = event.target.closest(".card");
      const fields = secretInputs(card);
      const next = fields[fields.indexOf(event.target) + 1];
      if (next) next.focus();
      else card.querySelector("[data-axr-keep]")?.click();
      return;
    }
    if (view === "home" && !event.target.closest("textarea, input, select, dialog")) {
      if (event.key === "Escape" && fromList && !inList()) return switchView();
      if ((event.key === "ArrowDown" || event.key === "ArrowUp") && inList()) {
        const opens = [...byId("axr-list").querySelectorAll(".open")].filter((one) => !one.closest("details:not([open])"));
        const at = opens.indexOf(document.activeElement);
        const to = opens[Math.max(0, Math.min(opens.length - 1, at < 0 ? 0 : at + (event.key === "ArrowDown" ? 1 : -1)))];
        if (to) {
          event.preventDefault();
          lit = to.dataset.rowOpen;
          to.focus();
        }
        return;
      }
    }
    const capsule = event.target.closest(".capsule");
    // A phone's Enter starts a new line; a keyboard's sends.
    if (event.target.tagName === "TEXTAREA" && capsule && event.key === "Enter" && !event.shiftKey && !event.isComposing && matchMedia("(pointer: fine)").matches) {
      event.preventDefault();
      sendCapsule(capsule);
    }
  });

  root.addEventListener("click", (event) => {
    if (moreOpen() && !event.target.closest(".strip, #axr-more, #axr-more-open")) closeMore({ restore: !event.target.closest("button") });
    const button = event.target.closest("button");
    if (!button) return;
    if (button.id === "axr-more-open") return moreOpen() ? closeMore() : openMore();
    if (button.id === "axr-deck-thread") {
      const open = current();
      if (open) setThread(open, threadShown(open) ? "closed" : "open");
      return;
    }
    if (button.id === "axr-deck-aside") {
      const open = current();
      if (open && onStage(open)) putAside(open.dataset.axrId, true);
      return;
    }
    if (button.dataset.deckHome !== undefined) return openTab("home");
    if (button.id === "axr-fullscreen") {
      const action = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
      action.catch(() => say("Fullscreen is unavailable in this browser."));
      return;
    }
    if (button.id === "axr-theme") {
      const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem("axr-theme", next); } catch {}
      button.setAttribute("aria-label", next === "light" ? "Switch to dark mode" : "Switch to light mode");
      for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.content = next === "light" ? "#eef1f7" : "#05070d";
      mate?.theme();
      themeFrames();
      return;
    }
    if (button.id === "axr-talk-open") return openConversation();
    const data = button.dataset;
    const card = button.closest(".card");
    const capsule = button.closest(".capsule");
    if (data.admin) decideAdmin(button);
    else if (data.tab) {
      if (moreOpen()) {
        // The entry More pushed becomes the screen's, so Back returns to where the page was.
        if (history.state?.more) history.replaceState({ tab: data.tab }, "", data.tab === "home" ? "/" : `/${data.tab}`);
        closeMore({ back: false, restore: false });
        openTab(data.tab, false);
      } else openTab(data.tab);
    }
    else if (data.close !== undefined) button.closest("dialog").close();
    else if (data.cv) {
      segment = data.cv;
      for (const one of sheet.querySelectorAll("[data-cv]")) one.setAttribute("aria-pressed", String(one === button));
      drawConversation(false, true);
    } else if (data.openCard) {
      if (!rowFor(data.openCard) && !stage?.aside.some((one) => one.id === data.openCard)) return;
      if (!docked()) sheet.close();
      listing = false;
      fromList = false;
      openTab("home");
      if (stage.aside.some((one) => one.id === data.openCard)) putAside(data.openCard, false);
      else show(data.openCard).catch(readFailed);
    } else if (data.task) openRecord(data.task).catch(readFailed);
    else if (capsule) {
      if (button.classList.contains("send")) sendCapsule(capsule);
      else if (button.classList.contains("attach")) capsule.querySelector('input[type="file"]').click();
      else if (data.chip !== undefined) {
        attached.set(capsule, attachedTo(capsule).filter((_, index) => index !== Number(data.chip)));
        drawChips(capsule);
      }
    } else if (data.page) {
      pageBy(Number(data.page));
    } else if (button.id === "axr-list-switch") switchView();
    else if (button.classList.contains("aside")) {
      asideOpen = true;
      scrollToAside = true;
      returnToList(lit ?? shown);
      drawPager(true);
    } else if (data.rowOpen) openFromList(data.rowOpen, button.closest(".row").classList.contains("away"));
    else if (data.rowAside) putAside(data.rowAside, true);
    else if (data.rowDone) doneFromList(data.rowDone);
    else if (!card) return;
    else if (data.threadCue !== undefined) {
      setThread(card, "open");
      if (button.classList.contains("draft-cue")) card.querySelector("[data-axr-reply] textarea")?.focus();
    }
    else if (data.threadCollapse !== undefined) setThread(card, "closed");
    else if (card.querySelector(".body").contains(button)) {
      event.preventDefault();
      if (!onStage(card)) return;
      const named = data.infAction;
      const action = named && card.querySelector(`.actions [data-axr-act="${CSS.escape(named)}"]`);
      const reply = card.querySelector("[data-axr-reply]");
      if (action) press(card, action);
      else if (data.infDraft && reply) {
        if (phone()) setThread(card, "open");
        reply.querySelector("textarea").value = data.infDraft;
        grow(reply);
        reply.querySelector("textarea").focus();
      }
    } else if (data.axrStep) step(card, Number(data.axrStep));
    else if (data.axrAside !== undefined && onStage(card)) putAside(card.dataset.axrId, true);
    else if (data.axrKeep || data.axrAct || data.axrDone !== undefined) press(card, button);
  });

  for (const scroller of sheet.querySelectorAll(".sheet-body, .conversation-scroll"))
    scroller.addEventListener("scroll", () => earlier(), { passive: true });

  async function refreshThread() {
    if (homeReading) await homeReading;
    const card = current();
    if (card && stage?.cards.some((row) => row.id === shown)) await readThread(card);
  }
  async function refreshWork() {
    await readHome();
    await READ[view]?.();
    if (railed()) await readActivity();
    const record = byId("axr-record");
    if (record.open && record.dataset.key) await openRecord(record.dataset.key);
  }
  // Native EventSource reconnects independently of the log DOM. Each new stream receives a fresh snapshot from the server.
  const events = new EventSource("/events");
  const on = (name, read) => events.addEventListener(name, (event) => read(event).catch(readFailed));
  events.addEventListener("live", (event) => liveChanged(JSON.parse(event.data)));
  events.addEventListener("emote", (event) => mate?.emote(JSON.parse(event.data).emote));
  on("sync", async () => {
    if (homeReading) await homeReading;
    syncAttention(true);
  });
  on("cards", readHome);
  on("thread", refreshThread);
  on("talk", async (event) => {
    setReach("");
    if (event?.data) {
      talkRevision++;
      applyTalk(event.data);
    } else await readTalk();
  });
  on("work", refreshWork);
  // The stream's first message after a restart carries the new key and the page code it serves.
  events.addEventListener("page", (event) => {
    const now = JSON.parse(event.data);
    token = now.token;
    if (pageCode && now.code && now.code !== pageCode) swapWhenIdle(now.code);
  });
  events.addEventListener("closed", () => setReach(CLOSED));
  events.addEventListener("error", () => setReach(LOST));
  function catchUp() {
    readHome().then(refreshThread).catch(readFailed);
    readTalk().catch(readFailed);
    refreshWork().catch(readFailed);
  }
  // Requests arrive without an event, so the count and the open list are read again every few seconds.
  setInterval(() => {
    if (document.hidden) return;
    (view === "admin" ? readAdmin() : readAdminCount()).catch(() => {});
  }, 10_000);
  readAdminCount().catch(() => {});
  window.addEventListener("online", catchUp);
  window.addEventListener("offline", () => setReach(LOST));
  events.addEventListener("ping", () => { if (off && byId("axr-reach").textContent.startsWith(LOST)) catchUp(); });
  document.addEventListener("visibilitychange", () => {
    syncAttention();
    if (!document.hidden) catchUp();
  });
  readTalk().catch(readFailed);
}
