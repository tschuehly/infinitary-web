"use strict";

// A card frame or a download is not the deck. Never send notification data to those clients.
async function pages() {
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return clients.filter((client) => {
    const url = new URL(client.url);
    return client.frameType === "top-level" && url.origin === self.location.origin &&
      /^\/(?:cards\/[\w.:-]+|tasks|activity|usage|admin)?$/.test(url.pathname);
  });
}

async function display(data) {
  if (data.kind === "withdraw") {
    for (const note of await self.registration.getNotifications()) {
      if (data.tags.some(({ id, stamp }) => note.tag === id && note.data?.stamp === stamp)) note.close();
    }
    return;
  }
  if (data.kind !== "test" && (await pages()).some((client) => client.visibilityState === "visible")) return;
  const { kind, id, life, stamp } = data;
  const tag = kind === "test" ? "test" : kind === "talk" ? `talk:${id}` : id;
  await self.registration.showNotification(data.title, {
    body: data.body, tag, renotify: true, data: { kind, id, life, stamp }, icon: "/icons/192.png",
  });
}
self.addEventListener("push", (event) => event.waitUntil(display(event.data.json())));

async function openNotice(note) {
  note.close();
  const { kind, id, life } = note.data;
  const [page] = await pages();
  if (page) {
    page.postMessage({ type: "notification", kind, id, life });
    await page.focus();
    return;
  }
  const url = new URL("/", self.location.origin);
  if (kind === "talk") url.searchParams.set("talk", id);
  if (kind === "card" || kind === "reply") {
    url.searchParams.set("card", id);
    if (kind === "reply") url.searchParams.set("reply", "1");
    if (life) url.searchParams.set("life", life);
  }
  const opened = await self.clients.openWindow(url.href);
  // Only a worker click, never an arbitrary URL, may bring a put-aside card back onto the stage.
  if (opened && (kind === "card" || kind === "reply")) opened.postMessage({ type: "notification", kind, id, life, asideOnly: true });
}
self.addEventListener("notificationclick", (event) => event.waitUntil(openNotice(event.notification)));

async function renew(event) {
  if (!event.oldSubscription || Notification.permission !== "granted") return;
  const read = async (path) => (await fetch(path, { redirect: "error" })).json();
  const [{ token }, { key }] = await Promise.all([read("/page"), read("/push/key")]);
  const subscription = event.newSubscription ?? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  // An old endpoint is required: renewal cannot turn a phone back on after a concurrent opt-out.
  const answer = await fetch("/push/subscribe", {
    method: "POST", redirect: "error", headers: { "content-type": "application/json", "x-axr-token": token },
    body: JSON.stringify({ key, subscription, previous: event.oldSubscription.endpoint }),
  });
  if (!answer.ok) throw new Error("Notification subscription not renewed");
  for (const page of await pages()) page.postMessage({ type: "subscription-renewed" });
}
// Let an opt-out finish last even when the new address was exposed before the renewal reached the server.
self.addEventListener("pushsubscriptionchange", (event) =>
  event.waitUntil(navigator.locks.request("axr-push-renewal", () => renew(event))));
