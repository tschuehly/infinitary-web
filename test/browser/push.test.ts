import assert from "node:assert/strict";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { chromium, type Response as BrowserResponse } from "playwright";
import { sampleState } from "../sample.ts";
import { setUp } from "../support/app.ts";
import { phone, receive } from "../support/push.ts";
import { more } from "../support/phone.ts";

// Approved phone plan: DevTools supplies delivery, but the root worker and Chromium's notification registry are real.
test("Talk enables alerts; foreground stays quiet, a reply replaces its card and opens the back", { timeout: 60000 }, async (t) => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "web-alerts-"));
  const requests: RequestInit[] = [];
  const { app, post, stop, changes, write, sent } = setUp(undefined, dir.path, undefined, {
    folder: dir.path, access: { tailnet: "test" }, request: async (_url, init) => {
      requests.push(init!);
      return new Response(null, { status: 201 });
    },
  });
  const { key } = await (await app.request("/push/key")).json();
  const renewed = { ...phone, endpoint: phone.endpoint + "2" };
  const inFlight = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  // Only the test listener uses HTTP loopback. Preserve the app's normal origin check.
  await using edge = createServer(getRequestListener(async (req, env) => {
    if (req.method === "POST" && req.url.endsWith("/push/subscribe") && (await req.clone().json()).previous === renewed.endpoint) {
      inFlight.resolve();
      await release.promise;
    }
    const headers = new Headers(req.headers);
    if (req.method !== "GET") headers.set("origin", `https://${headers.get("host")}`);
    return app.fetch(new Request(req, { headers }), env);
  }));
  await new Promise<void>((resolve) => edge.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(edge.address() as { port: number }).port}`;
  // The headless shell denies notifications even when granted. Use full Chromium in a disposable profile.
  const context = await chromium.launchPersistentContext("", { channel: "chromium", headless: true, permissions: ["notifications"],
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = context.pages()[0];
    const session = await context.newCDPSession(page);
    let registrationId = "";
    session.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
      const entry = registrations.find((one) => one.scopeURL === `${origin}/`);
      if (entry) registrationId = entry.registrationId;
    });
    await session.send("ServiceWorker.enable");
    page.setDefaultTimeout(10000);
    // Replace only enrollment with the RFC peer. A test must not register a device with a public push service.
    await page.addInitScript((peer) => {
      const permission = Notification.requestPermission.bind(Notification);
      Object.assign(Notification, { requestPermission() {
        document.body.dataset.prompt = String(navigator.userActivation.isActive);
        return permission();
      } });
      const current = () => {
        const endpoint = localStorage.getItem("subscribed");
        return endpoint ? { ...peer, endpoint, async unsubscribe() { localStorage.removeItem("subscribed"); return true; } } : null;
      };
      Object.assign(PushManager.prototype, {
        async getSubscription() { return current(); },
        async subscribe(options: PushSubscriptionOptionsInit) {
          if (!options.userVisibleOnly || !options.applicationServerKey) throw new Error("Missing enrollment keys");
          localStorage.setItem("subscribed", peer.endpoint);
          return current();
        },
      });
    }, phone);
    const [route, note] = sampleState().cards;
    await page.goto(`${origin}/cards/${note.id}`);
    const options = page.getByRole("dialog", { name: "Notifications on this phone" });
    await more(page);
    await page.locator("#axr-talk-open").click();
    await page.getByRole("button", { name: "Alerts" }).click();
    assert.equal(await page.locator("body").getAttribute("data-prompt"), null);
    await options.getByRole("switch", { name: "Buzz this phone" }).click();
    await options.getByRole("button", { name: "Send a test" }).click();
    await options.getByText(/^Test sent/).waitFor();
    assert.equal(await page.locator("body").getAttribute("data-prompt"), "true");
    assert.equal(receive(requests[0], key).kind, "test");
    await options.getByRole("switch", { name: "New cards" }).click();
    await options.getByText(/^On ·/).waitFor();
    assert.deepEqual(await (await post("/push/status", phone)).json(), { moments: { card: false, reply: true, talk: true } });
    const worker = context.serviceWorkers()[0];
    // Browser-driven key replacement must preserve custom switches without re-enabling a revoked phone.
    const expose = (peer: typeof phone) => page.evaluate((endpoint) => localStorage.setItem("subscribed", endpoint), peer.endpoint);
    const renew = (oldSubscription: typeof phone, newSubscription: typeof phone) => worker.evaluate(async (pair) => {
      let job: Promise<unknown> | undefined;
      const event = Object.assign(new Event("pushsubscriptionchange"), pair, {
        waitUntil(work: Promise<unknown>) { job = work; },
      });
      dispatchEvent(event);
      if (!job) throw new Error("Renewal handler did not run");
      return job.then(() => "saved", () => "refused");
    }, { oldSubscription, newSubscription });
    await expose(renewed);
    assert.equal(await renew(phone, renewed), "saved");
    assert.deepEqual(await (await post("/push/status", phone)).json(), { moments: null });
    assert.deepEqual(await (await post("/push/status", renewed)).json(), { moments: { card: false, reply: true, talk: true } });
    await options.getByRole("switch", { name: "Answers to my replies" }).click();
    await options.getByText(/^On ·/).waitFor();
    assert.deepEqual(await (await post("/push/status", phone)).json(), { moments: null });
    assert.deepEqual(await (await post("/push/status", renewed)).json(), { moments: { card: false, reply: false, talk: true } });
    await options.getByRole("button", { name: "Done" }).click();
    await page.locator("#axr-sheet [data-close]").click();
    // Wait for this event's actual work, including a deliberate decision not to show anything.
    await worker.evaluate(`{
      const wait = ExtendableEvent.prototype.waitUntil;
      ExtendableEvent.prototype.waitUntil = function(work) {
        if (this.type === 'push') self.finished(work);
        return wait.call(this, work);
      };
    }`);
    async function deliver(data: object) {
      await worker.evaluate("self.done = new Promise(resolve => self.finished = resolve); void 0");
      await session.send("ServiceWorker.deliverPushMessage", { origin: `${origin}/`, registrationId, data: JSON.stringify(data) });
      return worker.evaluate("self.done.then(async () => (await self.registration.getNotifications()).map(n => [n.tag, n.title]))");
    }
    const arrival = { kind: "card", id: route.id, title: "Decision", body: route.title, stamp: "first" };
    assert.deepEqual(await deliver(arrival), []);
    await page.goto("about:blank");
    assert.deepEqual(await deliver(arrival), [[route.id, "Decision"]]);
    const answer = { ...arrival, kind: "reply", title: "Reply", stamp: "answer", life: route.lifecycleId };
    assert.deepEqual(await deliver(answer), [[route.id, "Reply"]]);
    assert.deepEqual(await deliver({ kind: "withdraw", tags: [{ id: route.id, stamp: "first" }] }), [[route.id, "Reply"]]);
    await page.goto(`${origin}/cards/${note.id}`);
    await worker.evaluate(`(async () => {
      const [notification] = await registration.getNotifications();
      const event = new NotificationEvent('notificationclick', { notification });
      event.waitUntil = work => { self.clicked = work; };
      dispatchEvent(event);
      // A scripted click has no OS activation for focus(), but client messaging still reaches the real page.
      try { await self.clicked; } catch (error) { if (error.name !== 'InvalidAccessError') throw error; }
    })()`);
    await page.bringToFront();
    await page.locator(`[data-axr-id="${route.id}"][data-thread="open"] textarea`).waitFor();
    assert.deepEqual(changes(), []);
    await page.goto(`${origin}/?card=${route.id}&reply=1`);
    await page.locator(`[data-axr-id="${route.id}"][data-thread="open"] textarea`).waitFor();
    await more(page);
    await page.locator("#axr-talk-open").click();
    await page.getByRole("button", { name: "Alerts" }).click();
    await options.getByText(/^On ·/).waitFor();
    assert.equal(await options.getByRole("switch", { name: "New cards" }).isChecked(), false);
    // A replacement may be visible before the worker reaches the Mac. Re-enroll and choose
    // different filters during that gap: there must still be only one recipient when it closes.
    await options.getByRole("button", { name: "Done" }).click();
    const early = { ...phone, endpoint: phone.endpoint + "3" };
    await expose(early);
    const replacing = renew(renewed, early);
    await inFlight.promise;
    await page.getByRole("button", { name: "Alerts" }).click();
    await options.getByText("Off", { exact: true }).waitFor();
    await options.getByRole("switch", { name: "Buzz this phone" }).click();
    await options.getByText(/^On ·/).waitFor();
    await options.getByRole("switch", { name: "New cards" }).click();
    await options.getByText(/^On ·/).waitFor();
    const refreshed = Promise.withResolvers<BrowserResponse>();
    page.on("response", (response) => {
      if (response.url().endsWith("/push/status")) refreshed.resolve(response);
    });
    release.resolve();
    assert.equal(await replacing, "saved");
    const phones = () => JSON.parse(readFileSync(join(dir.path, "push.json"), "utf8")).phones;
    assert.equal(phones().length, 1);
    assert.deepEqual(await (await refreshed.promise).json(), { moments: { card: false, reply: true, talk: true } });
    await options.getByText(/^On ·/).waitFor();
    const reads = () => sent().filter((args) => args[1] === "inf:cards:list").length;
    const before = reads();
    write({ ...sampleState(), revision: 1, cards: [route, { ...note, awaiting: "answer", sentBackAt: note.createdAt }] });
    await t.waitFor(() => assert.ok(reads() >= before + 2 && sent().some((args) => args[0] === "watch" &&
      args[args.indexOf("--after") + 1] === "1")), { timeout: 6000 });
    write({ ...sampleState(), revision: 2, cards: [route, note, { ...route, id: "card-3-plan" }] });
    await t.waitFor(() => assert.ok(requests.length >= 2), { timeout: 6000 });
    assert.deepEqual(requests.map((request) => receive(request, key).kind), ["test", "reply"]);
    const latest = { ...phone, endpoint: phone.endpoint + "4" };
    await expose(latest);
    assert.equal(await renew(early, latest), "saved");
    await options.getByRole("switch", { name: "Buzz this phone" }).click();
    await options.getByText("Off", { exact: true }).waitFor();
    assert.equal(phones().length, 0);
    assert.deepEqual(await (await post("/push/status", latest)).json(), { moments: null });
    assert.equal(await renew(latest, phone), "refused");
    assert.deepEqual(await (await post("/push/status", phone)).json(), { moments: null });
    await page.goto(`${origin}/?card=${route.id}&reply=1&life=older-opening`);
    await page.getByText("That card closed.").waitFor();
    assert.deepEqual(changes(), []);
    // The Mac can be closed at launch. Recovery refreshes the deck, not the document or its event listeners.
    write({ ...sampleState(), closed: true });
    await page.goto(origin);
    await page.locator("#axr-reach").waitFor();
    write(sampleState());
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.locator("#axr-reach").waitFor({ state: "hidden" });
    await more(page);
    await page.locator("#axr-talk-open").click();
    await page.getByRole("button", { name: "Alerts" }).click();
    await options.getByText("Off", { exact: true }).waitFor();
  } finally {
    release.resolve();
    await context.close();
    stop();
    edge.closeAllConnections();
  }
});
