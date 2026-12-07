// Lab check: tap a card button at phone size and time each stage until the next card shows.
import { writeFileSync } from "node:fs";
import { chromium } from "playwright";

const base = `https://127.0.0.1:${process.env.LAB_PORT ?? 18790}`;
const trials = Number(process.env.TRIALS ?? 12);
const cpu = Number(process.env.CPU ?? 1);
const rtt = Number(process.env.RTT ?? 0);
const pick = process.env.PICK === "yes";

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 412, height: 915 },
  deviceScaleFactor: 2.625,
  isMobile: true,
  hasTouch: true,
  ignoreHTTPSErrors: true,
  userAgent:
    "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
});
const page = await context.newPage();
const cdp = await context.newCDPSession(page);
if (cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
if (rtt) {
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: rtt, downloadThroughput: -1, uploadThroughput: -1 });
}

const results = [];
for (let trial = 0; trial < trials; trial++) {
  await (await context.request.get(`${base}/__lab/reset?cards=6&nonce=-${Date.now()}`)).text();
  await page.goto(`${base}/`);
  await page.waitForSelector("#axr-stage .card");
  await page.waitForTimeout(Number(process.env.SETTLE ?? 400));
  await page.evaluate(() => {
    const lab = (window.__lab = {});
    document.addEventListener("pointerdown", () => (lab.down ??= performance.now()), { capture: true });
    document.addEventListener("click", () => (lab.click ??= performance.now()), { capture: true });
    const stage = document.getElementById("axr-stage");
    const first = stage.querySelector(".card").dataset.axrId;
    lab.from = first;
    new MutationObserver(() => {
      const card = stage.querySelector(".card");
      if (card && card.dataset.axrId !== first && !lab.swap) {
        lab.swap = performance.now();
        lab.to = card.dataset.axrId;
        requestAnimationFrame(() => requestAnimationFrame(() => (lab.paint = performance.now())));
      }
    }).observe(stage, { childList: true });
    new MutationObserver(() => {
      const text = document.getElementById("axr-status").textContent;
      if (text.startsWith("Pressed") && !lab.pressed) lab.pressed = performance.now();
      if (text && !text.startsWith("Pressed")) lab.other = text;
    }).observe(document.getElementById("axr-status"), { childList: true, characterData: true, subtree: true });
  });
  if (pick) await page.tap('#axr-stage input[name="route"][value="tailscale"]');
  await (await context.request.get(`${base}/__lab/log`)).json();
  const before = (await (await context.request.get(`${base}/__lab/log`)).json()).now;
  await page.tap('#axr-stage .actions [data-axr-act="save-defer"]');
  await page.waitForFunction(() => window.__lab.paint, null, { timeout: 20_000 });
  await page.waitForTimeout(300);
  const lab = await page.evaluate(() => {
    const lab = window.__lab;
    const resources = performance
      .getEntriesByType("resource")
      .filter((one) => one.startTime >= lab.down - 1)
      .map((one) => ({
        path: new URL(one.name).pathname,
        start: one.startTime - lab.down,
        end: one.responseEnd - lab.down,
      }));
    return { ...lab, resources };
  });
  const log = await (await context.request.get(`${base}/__lab/log`)).json();
  const rows = log.rows.filter((row) => row.start >= before);
  const requests = log.requests.filter((row) => row.start >= before && !row.path.startsWith("/__lab"));
  results.push({
    trial,
    from: lab.from,
    to: lab.to,
    other: lab.other,
    pressedMs: lab.pressed - lab.down,
    swapMs: lab.swap - lab.down,
    paintMs: lab.paint - lab.down,
    resources: lab.resources,
    serverRequests: requests.map((r) => ({ ...r, ms: r.end - r.start })),
    axiCalls: rows.map((r) => ({ call: r.call, start: r.start - before, ms: r.end - r.start })),
  });
  process.stderr.write(`trial ${trial}: paint ${Math.round(lab.paint - lab.down)} ms\n`);
}
await browser.close();
const sorted = results.map((r) => r.paintMs).sort((a, b) => a - b);
const median = sorted[Math.floor(sorted.length / 2)];
const LIMIT = 200;
const ok = median <= LIMIT;
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify({ cpu, rtt, pick, mode: process.env.AXI_MODE ?? "standin", results }, null, 1));
console.log(`${ok ? "PASS" : "FAIL"}: next card painted within ${LIMIT} ms of the tap: median ${Math.round(median)} ms (n=${sorted.length}, p90 ${Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))])} ms)`);
process.exit(ok ? 0 : 1);
