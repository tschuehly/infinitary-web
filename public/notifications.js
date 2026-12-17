"use strict";

window.axrNotifications = ({ get, post, open }) => {
  const sheet = document.getElementById("axr-notifications");
  const field = (name) => document.getElementById(`axr-push-${name}`);
  const master = field("master"), state = field("state"), group = sheet.querySelector("fieldset");
  const names = ["card", "reply", "talk"];
  const supported = window.isSecureContext && "serviceWorker" in navigator && "Notification" in window && "PushManager" in window;
  const service = navigator.serviceWorker;
  let registration, subscription, moments, waiting = false;

  function render(message) {
    const denied = supported && Notification.permission === "denied";
    master.checked = !!moments;
    master.disabled = waiting || !supported || (denied && !moments);
    group.disabled = waiting || !moments || denied;
    for (const name of names) {
      field(name).disabled = group.disabled;
      field(name).checked = moments?.[name] ?? true;
    }
    state.textContent = !supported ? "Use Chrome with a trusted HTTPS address to receive notifications." :
      denied ? "Blocked. In Chrome, open Site settings → Notifications and allow this site." :
      message || (moments ? "On · This phone" : "Off");
  }
  async function change(work) {
    if (waiting) return;
    waiting = true;
    render("Checking…");
    let message;
    try { message = await work(); }
    catch (error) {
      message = error.name === "NotAllowedError" ? "Permission not granted. Tap the switch to try again." :
        "Couldn’t confirm the change. Check your connection and reopen Alerts.";
    } finally { waiting = false; render(message); }
  }
  async function read() {
    registration = await service.getRegistration("/");
    subscription = await registration?.pushManager.getSubscription();
    moments = subscription ? (await post("/push/status", { endpoint: subscription.endpoint })).moments : null;
  }
  async function save(next) {
    const { key } = await (await get("/push/key")).json();
    const bound = subscription?.options?.applicationServerKey;
    if (bound && btoa(String.fromCharCode(...new Uint8Array(bound))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "") !== key) {
      await subscription.unsubscribe();
      subscription = null;
    }
    if (!subscription) {
      await service.register("/sw.js", { scope: "/" });
      registration = await service.ready;
      subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    }
    moments = (await post("/push/subscribe", { key, subscription, moments: next })).moments;
  }
  document.getElementById("axr-alerts").addEventListener("click", () => {
    sheet.showModal();
    if (supported) change(read);
    else render();
  });
  master.addEventListener("change", () => {
    const enable = master.checked;
    change(async () => {
      if (enable) {
        if (await Notification.requestPermission() !== "granted") return "Not enabled. Tap the switch to try again.";
        await save({ card: true, reply: true, talk: true });
      } else {
        await post("/push/subscribe", { endpoint: subscription.endpoint }, true, "DELETE");
        moments = null;
        await subscription.unsubscribe();
        subscription = null;
        for (const note of await registration.getNotifications()) note.close();
      }
    });
  });
  for (const name of names) field(name).addEventListener("change", () => {
    const next = { ...moments, [name]: field(name).checked };
    change(() => save(next));
  });
  field("test").addEventListener("click", () => change(async () => {
    try {
      await post("/push/test", { endpoint: subscription.endpoint });
      return "Test sent. Check this phone’s notifications.";
    } catch {
      await read();
      return moments ? "Couldn’t confirm the test. Check your connection." : "Subscription expired. Turn alerts on again.";
    }
  }));

  if (!supported) return;
  service.addEventListener("message", (event) => {
    if (event.source?.scriptURL !== new URL("/sw.js", location.href).href || event.data?.type !== "notification") return;
    if (sheet.open) sheet.close();
    open(event.data);
  });
  return async (rows, talk = false) => {
    try {
      if (document.hidden) return;
      const worker = await service.getRegistration("/");
      if (!worker) return;
      for (const note of await worker.getNotifications()) {
        const data = note.data;
        if (data?.kind === "talk" && talk) note.close();
        if (!rows || !["card", "reply"].includes(data?.kind)) continue;
        const row = rows.find((one) => one.id === note.tag);
        if (!row || row.seen || row.kind === "ended") note.close();
      }
    } catch { /* Notification access can be revoked while the page is open. */ }
  };
};
