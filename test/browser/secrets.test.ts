// Phone Secrets plan: only the host's Save owns masked values, even when the body has its own script.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempDisposableSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getRequestListener } from "@hono/node-server";
import { chromium, type Page } from "playwright";
import { setUp } from "../support/app.ts";
import { secretCard, secretUseCard, testDoor } from "../support/secrets.ts";

async function phone(world: ReturnType<typeof setUp>, run: (page: Page) => Promise<void>) {
  // The isolated phone preview runs on HTTP loopback; the gate expects its own HTTPS origin.
  await using server = createServer(getRequestListener((request, env) => {
    const headers = new Headers(request.headers);
    if (request.method === "POST") headers.set("origin", `https://${headers.get("host")}`);
    return world.app.fetch(new Request(request, { headers }), env);
  }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    page.setDefaultTimeout(5000);
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    await run(page);
  } finally {
    await browser.close();
    server.closeAllConnections();
  }
}

// Secrets use incident: the web footer must explain where to approve instead of offering a press that only closes the card.
test("a Secrets use stays open for Touch ID on the Mac and Not now still works on the phone", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-phone-secret-use-"));
  const world = setUp(undefined, folder.path);
  const use = secretUseCard();
  world.write({ cards: [use] });
  await phone(world, async (page) => {
    const footer = page.locator(".card > .actions");
    assert.match(await footer.innerText(), /Touch ID.*Mac|Mac.*Touch ID/);
    assert.deepEqual(await footer.getByRole("button").allTextContents(), ["Not now"]);
    await page.locator("#axr-deck-thread").tap();
    await page.locator(".thread-done").waitFor();
    assert.match(await footer.innerText(), /Touch ID.*Mac|Mac.*Touch ID/);
    assert.deepEqual(world.changes(), []);
    await footer.getByRole("button", { name: "Not now" }).tap();
    await page.locator("#axr-empty").waitFor();
    assert.deepEqual(world.changes().map((args) => args.slice(-2)), [[use.id, use.actions[1].id]]);
  });
});

const value = () => randomBytes(18).toString("base64url");

test("Save bypasses the frame, a refusal renews the fields and Enter advances then saves", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-secret-save-"));
  const world = setUp(undefined, folder.path);
  await using door = await testDoor(folder.path);
  const first = secretCard();
  const refusal = "That secret changed. Check the version before saving.";
  world.write({ cards: [{ ...first, body: `${first.body}<script>document.body.dataset.ready='yes'</script>` }] });
  door.reply = (id) => {
    world.write({ cards: [secretCard("new-pass", "next")] });
    return { t: "result", id, ok: true, value: { kept: false, words: refusal } };
  };
  await phone(world, async (page) => {
    const posts: string[] = [];
    page.on("request", (req) => { if (req.method() === "POST") posts.push(new URL(req.url()).pathname); });
    const frame = page.frameLocator(".body iframe");
    await frame.locator("body[data-ready=yes]").waitFor();
    assert.equal(await frame.locator("input").count(), 0);
    assert.equal(await frame.locator("[data-inf-secret-elsewhere]").isVisible(), false);
    const fields = page.locator("input[type=password]");
    assert.equal(await fields.count(), 2);
    assert.equal(await fields.evaluateAll((inputs) => inputs.every((input) =>
      input instanceof HTMLInputElement && !input.closest("form, .body") && !input.name && !input.spellcheck &&
      input.getAttribute("autocomplete") === "off" && input.getAttribute("autocapitalize") === "off")), true);
    await page.getByLabel("DHL_API_KEY · production").fill(value());
    await page.getByLabel("DHL_API_SECRET · production · replaces version 2").fill(value());
    await page.getByRole("button", { name: "Save secrets" }).tap();
    await page.locator('[data-axr-version="next/life-1"] .actions [role=alert]').waitFor();
    assert.equal(await page.locator(".actions [role=alert]").textContent(), refusal);
    assert.equal(await fields.first().inputValue(), "");
    assert.equal(await page.locator("[data-inf-secret-elsewhere]").isVisible(), false);
    door.reply = (id) => {
      world.write({ cards: [] });
      return { t: "result", id, ok: true, value: { kept: true } };
    };
    // A replacement must keep pasted key lines, including a final newline, through a later edit.
    const line = value();
    const kept = [value(), `${line}\r\nR\n${line}\n`];
    await fields.first().fill(kept[0]);
    await fields.first().press("Enter");
    assert.equal(await fields.last().evaluate((field) => field === document.activeElement), true);
    await fields.last().evaluate((field, line) => {
      if (!(field instanceof HTMLInputElement)) throw new Error("No replacement field");
      const clipboardData = new DataTransfer();
      const text = `${line}\r\nX\n${line}\n`;
      clipboardData.setData("text/plain", text);
      // A dispatched paste does not perform the browser's default insertion.
      if (field.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true })))
        document.execCommand("insertText", false, text);
      field.setSelectionRange(line.length + 2, line.length + 3);
    }, line);
    await page.keyboard.insertText("R");
    const controls = await fields.elementHandles();
    await fields.last().press("Enter");
    await page.locator("#axr-empty").waitFor();
    for (const control of controls) assert.equal(await control.inputValue(), "");
    assert.deepEqual(posts, [`/cards/${first.id}/keep`, `/cards/${first.id}/keep`]);
    const last = door.frames.at(-1) as { args: { pass: string; values: { value: string }[] }[] };
    assert.equal(last.args[0].pass, "new-pass");
    assert.equal(last.args[0].values.length, kept.length);
    assert.equal(last.args[0].values.every((one, i) => one.value === kept[i]), true);
    assert.deepEqual(world.changes(), []);
    assert.equal(await page.locator(".saved-draft").count(), 0);
  });
});

test("only a host keep offers fields, and Don’t save sends no secret as an answer or draft", async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "web-secret-decline-"));
  const world = setUp(undefined, folder.path);
  const card = secretCard();
  world.write({ cards: [{ ...card, author: "crewmate" }] });
  await phone(world, async (page) => {
    const fields = page.locator("input[type=password]");
    assert.equal(await fields.count(), 0);
    world.write({ cards: [{ ...card, actions: [{ id: "unlock", label: "Unlock", effect: { kind: "host", op: "secrets-decision" } }] }] });
    const url = new URL(`/cards/${card.id}`, page.url()).href;
    await page.goto(url);
    await page.getByRole("button", { name: "Unlock" }).waitFor();
    assert.equal(await fields.count(), 0);
    card.title = "Add DHL_API_KEY";
    card.actions[1].label = "Save secret";
    card.actions[1].effect.arg = JSON.stringify({ fields: [{ id: "s1", name: "DHL_API_KEY" }] });
    world.write({ cards: [card] });
    await page.goto(url);
    const entered = value();
    await fields.fill(entered);
    // A refusal is actionable immediately, even before the list refresh returns from the Mac.
    const refresh = Promise.withResolvers<void>();
    await page.route("**/home", async (route) => {
      await refresh.promise;
      await route.continue();
    }, { times: 1 });
    try {
      await page.getByRole("button", { name: "Save secret" }).tap();
      await page.locator(".actions [role=alert]").filter({ hasText: "closed on the Mac" }).waitFor();
      page.once("dialog", (question) => question.accept());
      await page.getByRole("button", { name: "Don’t save" }).tap();
    } finally {
      refresh.resolve();
    }
    await page.locator("#axr-empty").waitFor();
    assert.equal(await page.locator(".saved-draft").count(), 0);
    assert.equal(JSON.stringify([world.sent(), world.inputs(), world.logged]).includes(entered), false);
    assert.deepEqual(world.changes().map((args) => args.slice(0, 2)), [["card", "act"]]);
    assert.equal(world.changes()[0].includes("pass-dont"), true);
    assert.equal(world.changes()[0].includes("--answer"), false);
  });
});
