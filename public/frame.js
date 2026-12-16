/*
 * The bridge in a card's sealed frame (src/frame.ts), run before any of the card's own scripts. It
 * serves the card the parts of Infinitary's window.inf a web page can (theme, staged settings, its
 * own recordings) and talks to the page only by postMessage. It never presses a choice: inf.action
 * only points at a footer button, and a press needs a tap on the page itself (public/app.js).
 * After Infinitary 0.8.19's src/shared/plugins/frameScript.ts and frameFormScript.ts.
 */
(() => {
  "use strict";
  const host = window.parent;
  const post = (message) => host.postMessage({ axrFrame: 1, ...message }, "*");

  // Leaving this document would put another site in the card's place. The sandbox already keeps the
  // page, popups and forms out of reach; this refuses the frame's own navigations where the browser offers it.
  try {
    window.navigation?.addEventListener("navigate", (event) => {
      if (event.cancelable && !event.hashChange) event.preventDefault();
    });
  } catch {}
  // A peer connection is the one way out the content policy does not cover.
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel"])
    try { Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false }); } catch {}

  let theme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
  let themeListeners = [];
  const staged = new Map();
  const appliers = new Map();
  let started = false;

  const refused = () => Promise.reject(new Error("Only Infinitary's own window answers this."));
  const inf = {
    version: 2,
    get theme() { return theme; },
    get state() { return undefined; },
    get birthState() { return undefined; },
    onTheme(listener) {
      themeListeners.push(listener);
      return () => { themeListeners = themeListeners.filter((one) => one !== listener); };
    },
    onState() { return () => {}; },
    onStore() { return () => {}; },
    subscribe() {
      const ready = refused();
      ready.catch(() => {});
      return { ready, unsubscribe: () => Promise.resolve() };
    },
    action(id) {
      post({ type: "action", id: String(id) });
      return Promise.resolve();
    },
    fetch: refused,
    store: refused,
    data: refused,
    picture() {},
    expand() { return false; },
    expanded() { return undefined; },
    // A JSON snapshot that joins the answers a footer tap sends; apply sets the card's controls back to one.
    stage(name, value, apply) {
      const key = String(name);
      const json = value === undefined ? undefined : JSON.stringify(value);
      if (json === undefined) {
        staged.delete(key);
        appliers.delete(key);
      } else {
        staged.set(key, json);
        if (typeof apply === "function") appliers.set(key, apply);
      }
      changedSoon();
    },
  };
  Object.freeze(inf);
  for (const spelling of ["inf", "fm"]) Object.defineProperty(window, spelling, { value: inf, enumerable: true });
  for (const spelling of ["infAction", "fmAction"]) Object.defineProperty(window, spelling, { value: (id) => { inf.action(id); } });

  /* ---------- the body's questions, read as the page reads its own (public/app.js answers) ---------- */

  const FIELDS = "input[name], select[name], textarea[name]";
  const isWriteIn = (control) => control.matches("[data-inf-write-in]");
  // A control the person cannot reach is no question, as Infinitary's bridge reads it.
  const away = (control) =>
    control.disabled || Boolean(control.closest("[hidden], [inert]")) || /^(file|image|submit|reset|button)$/i.test(control.type);
  function writtenFor(choice) {
    let field = choice.axrWritten;
    if (!field) {
      field = document.createElement("input");
      field.className = "written";
      field.setAttribute("aria-label", "Your own words");
      (choice.closest("label") ?? choice).after(field);
      choice.axrWritten = field;
    }
    return field;
  }
  function showWritten() {
    for (const choice of document.querySelectorAll("input[data-inf-write-in]:is([type=radio],[type=checkbox])"))
      if (choice.checked || choice.axrWritten) writtenFor(choice).hidden = !choice.checked;
    for (const select of document.querySelectorAll("select[name]")) {
      const picked = select.selectedOptions[0];
      const other = picked && isWriteIn(picked);
      if (other || select.axrWritten) writtenFor(select).hidden = !other;
    }
  }
  function fields() {
    const groups = new Map();
    for (const control of document.querySelectorAll(FIELDS)) {
      if (away(control)) continue;
      const name = control.getAttribute("name");
      const group = groups.get(name) ?? { name, values: [], box: false, required: false };
      groups.set(name, group);
      group.required ||= control.required;
      if (control.type === "checkbox" || control.type === "radio") {
        group.box ||= control.type === "checkbox";
        if (control.checked) group.values.push(isWriteIn(control) ? writtenFor(control).value.trim() : control.value);
      } else if (control.tagName === "SELECT" && control.selectedOptions[0] && isWriteIn(control.selectedOptions[0])) {
        group.values.push(writtenFor(control).value.trim());
      } else group.values.push(control.value.trim());
    }
    return [...groups.values()];
  }
  /** What the person changed, by question name, so a revision of the card starts from it (public/app.js picksOf). */
  function picks() {
    const list = [];
    for (const control of document.querySelectorAll(FIELDS)) {
      const name = control.getAttribute("name");
      if (control.type === "checkbox" || control.type === "radio") {
        if (control.checked === control.defaultChecked) continue;
        list.push({ name, value: control.value, checked: control.checked, written: control.axrWritten?.value ?? "" });
      } else if (control.tagName === "SELECT") {
        const chosen = control.selectedOptions[0];
        if (!chosen || chosen.defaultSelected) continue;
        list.push({ name, value: chosen.value, label: chosen.textContent, written: control.axrWritten?.value ?? "" });
      } else if (control.value !== control.defaultValue) list.push({ name, value: control.value, text: true });
    }
    return list;
  }
  const reading = () => ({ fields: fields(), staged: [...staged], picks: picks(), recordings: recordings() });

  /** The card's own change event follows each restored pick, as Infinitary dispatches one when it restores a group. */
  function putPicks(list) {
    for (const pick of Array.isArray(list) ? list : []) {
      if (!pick || typeof pick.name !== "string") continue;
      const controls = [...document.querySelectorAll(FIELDS)].filter((one) => one.getAttribute("name") === pick.name);
      let changed;
      if (pick.text) {
        changed = controls.find((one) => one.type !== "checkbox" && one.type !== "radio" && one.tagName !== "SELECT");
        if (changed) changed.value = String(pick.value);
      } else if (pick.label !== undefined) {
        changed = controls.find((one) => one.tagName === "SELECT");
        const option = changed && [...changed.options].find((one) => one.value === pick.value && one.textContent === pick.label);
        if (!option) continue;
        option.selected = true;
        if (isWriteIn(option)) writtenFor(changed).value = String(pick.written ?? "");
      } else {
        changed = controls.find((one) => one.value === pick.value && (one.type === "checkbox" || one.type === "radio"));
        if (!changed) continue;
        changed.checked = Boolean(pick.checked);
        if (changed.checked && isWriteIn(changed)) writtenFor(changed).value = String(pick.written ?? "");
      }
      changed?.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }
  function restore(list, settings) {
    for (const [name, json] of Array.isArray(settings) ? settings : []) {
      const apply = appliers.get(name);
      if (typeof apply !== "function" || typeof json !== "string") continue;
      // A card whose apply refuses or fails on a setting keeps what it shows and stages.
      try { apply(JSON.parse(json)); } catch {}
    }
    putPicks(list);
    showWritten();
    changedSoon();
  }

  let reporting = false;
  function changedSoon() {
    if (reporting || !started) return;
    reporting = true;
    setTimeout(() => {
      reporting = false;
      post({ type: "answers", ...reading() });
    });
  }

  function focusQuestion(at) {
    const groups = fields();
    if (!groups.length) return;
    const name = groups[((Number(at) % groups.length) + groups.length) % groups.length].name;
    const control = [...document.querySelectorAll(FIELDS)].find((one) => one.getAttribute("name") === name && !away(one));
    for (let node = control?.parentElement; node; node = node.parentElement) if (node.tagName === "DETAILS") node.open = true;
    control?.focus();
  }

  /* ---------- recordings, asked of the page a whole file at a time ---------- */

  const MEDIA = /^app-frame:\/\/media\/([A-Za-z0-9_][A-Za-z0-9_-]*\.(mp4|gif|m4a|mp3|wav))$/;
  const asked = new Map();
  const waiting = new Map();
  function recording(name) {
    let promise = asked.get(name);
    if (!promise) {
      promise = new Promise((resolve, reject) => waiting.set(name, { resolve, reject }));
      asked.set(name, promise);
      post({ type: "media", name });
    }
    return promise;
  }
  const reachable = (node) => {
    for (let at = node; at && at !== document.body; at = at.parentElement)
      if (at.hasAttribute("hidden") || at.inert || getComputedStyle(at).display === "none") return false;
    return true;
  };
  /**
   * The card's own recordings and whether the card shows each. One its script keeps hidden, as when the script
   * cannot start, the page plays outside the frame. Read only once the page has loaded, so a script that
   * reveals its player on load is not answered with a second one.
   */
  let settled = false;
  const labels = new Map();
  function recordings() {
    if (!settled) return undefined;
    const list = [];
    for (const figure of document.querySelectorAll("figure[data-inf-demo], figure[data-inf-sound]")) {
      const demo = figure.hasAttribute("data-inf-demo");
      const found = MEDIA.exec(figure.getAttribute(demo ? "data-inf-demo" : "data-inf-sound") ?? "");
      if (!found) continue;
      list.push({ name: found[1], label: labels.get(figure) ?? "", sound: !demo || figure.getAttribute("data-inf-demo-sound") === "true", shown: reachable(figure) });
    }
    return list;
  }
  function players() {
    for (const figure of document.querySelectorAll("figure[data-inf-demo], figure[data-inf-sound]")) {
      const demo = figure.hasAttribute("data-inf-demo");
      const found = MEDIA.exec(figure.getAttribute(demo ? "data-inf-demo" : "data-inf-sound") ?? "");
      if (!found) continue;
      const [, name, kind] = found;
      const poster = figure.querySelector(":scope > img");
      labels.set(figure, (poster?.alt || figure.querySelector("figcaption")?.textContent || "").trim().slice(0, 300));
      const holder = document.createElement("span");
      holder.className = "axr-demo";
      const play = document.createElement("button");
      play.type = "button";
      play.textContent = demo ? "Play recording" : "Play sound";
      if (poster) {
        poster.replaceWith(holder);
        holder.append(poster);
      } else figure.prepend(holder);
      holder.append(play);
      play.addEventListener("click", async () => {
        play.disabled = true;
        play.textContent = "Loading…";
        let source;
        try {
          source = URL.createObjectURL(await recording(name));
        } catch {
          play.disabled = false;
          play.textContent = "Could not load it. Try again";
          asked.delete(name);
          return;
        }
        let player;
        if (kind === "gif") {
          player = document.createElement("img");
          player.alt = poster?.alt ?? "";
        } else {
          player = document.createElement(kind === "mp4" ? "video" : "audio");
          player.controls = true;
          player.autoplay = true;
          player.setAttribute("playsinline", "");
          player.muted = kind === "mp4" && figure.getAttribute("data-inf-demo-sound") !== "true";
          if (poster?.alt) player.setAttribute("aria-label", poster.alt);
        }
        for (const size of ["width", "height"]) if (poster?.getAttribute(size)) player.setAttribute(size, poster.getAttribute(size));
        player.src = source;
        holder.replaceWith(player);
        if (player.play) player.play().catch(() => {});
      });
    }
  }

  /* ---------- the page's messages ---------- */

  window.addEventListener("message", (event) => {
    if (event.source !== host) return;
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.type === "theme") {
      theme = data.theme === "light" ? "light" : "dark";
      document.documentElement.dataset.theme = theme;
      document.documentElement.toggleAttribute("data-compact", data.compact === true);
      for (const listener of themeListeners.slice()) try { listener(theme); } catch {}
    } else if (data.type === "collect") post({ type: "collected", id: data.id, ...reading() });
    else if (data.type === "restore") restore(data.picks, data.staged);
    else if (data.type === "step") focusQuestion(data.at);
    else if (data.type === "media" && waiting.has(data.name)) {
      const { resolve, reject } = waiting.get(data.name);
      waiting.delete(data.name);
      if (data.blob instanceof Blob) resolve(data.blob);
      else reject(new Error("unavailable"));
    }
  });

  /* ---------- what the page hears without asking ---------- */

  let touched = false;
  const touch = (event) => {
    if (!event.isTrusted) return;
    changedSoon();
    if (touched) return;
    touched = true;
    post({ type: "touched" });
  };
  for (const type of ["input", "change", "click"]) document.addEventListener(type, touch, true);
  document.addEventListener("input", () => { showWritten(); changedSoon(); }, true);
  document.addEventListener("change", () => { showWritten(); changedSoon(); }, true);

  const typing = () => Boolean(document.activeElement?.matches?.("input:not([type=checkbox], [type=radio], [type=range]), textarea, select, [contenteditable]"));
  document.addEventListener("focusin", () => post({ type: "focus", typing: typing() }));
  document.addEventListener("focusout", () => setTimeout(() => post({ type: "focus", typing: typing() })));

  // Links leave only through the page, which opens an HTTPS address in the browser; a body's buttons point.
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : event.target?.parentElement;
    const anchor = target?.closest("a[href], a[*|href]");
    if (anchor) {
      const href = anchor.getAttribute("href") ?? anchor.getAttributeNS("http://www.w3.org/1999/xlink", "href") ?? "";
      if (href.startsWith("#")) return;
      event.preventDefault();
      if (/^https:\/\//i.test(href)) post({ type: "link", href });
      return;
    }
    const acting = target?.closest("[data-inf-action]");
    if (acting) {
      event.preventDefault();
      inf.action(acting.getAttribute("data-inf-action"));
      return;
    }
    const drafting = target?.closest("[data-inf-draft]");
    if (drafting) {
      event.preventDefault();
      post({ type: "draft", words: drafting.getAttribute("data-inf-draft") ?? "" });
    }
  }, true);

  let height = -1;
  function measure() {
    const px = Math.ceil(document.documentElement.getBoundingClientRect().height);
    if (px === height) return;
    height = px;
    post({ type: "height", px });
  }

  document.addEventListener("DOMContentLoaded", () => {
    players();
    showWritten();
    started = true;
    // Ready goes first: the page heeds nothing else a document says before it.
    post({ type: "ready" });
    new ResizeObserver(measure).observe(document.body);
    new MutationObserver(changedSoon).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden", "inert", "disabled"] });
    measure();
    changedSoon();
  }, { once: true });
  // Pictures and faces change the height after the document is read.
  window.addEventListener("load", () => {
    measure();
    setTimeout(() => {
      settled = true;
      changedSoon();
    }, 500);
  });
})();
