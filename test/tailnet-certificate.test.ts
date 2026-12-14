import assert from "node:assert/strict";
import { test } from "node:test";
import { keepCertificate } from "../src/tailscale.ts";

const DAY = 24 * 60 * 60 * 1000;

// The bug: after a restart the service started before Tailscale had a certificate, tried once, and served the
// tailnet without one for hours. It must keep asking until Tailscale has one, then go back to daily renewal.
test("a missing tailnet certificate is asked for again every 30 seconds until it arrives", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const answers = ["Tailscale is not running", "Tailscale is not running", "ready"];
  let asked = 0;
  const used: string[] = [];
  let missed = 0;
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  keepCertificate(
    async () => {
      const answer = answers[Math.min(asked++, answers.length - 1)];
      if (answer !== "ready") throw new Error(answer);
      return { domain: "mac.tail0000.ts.net", pem: "-----BEGIN CERTIFICATE-----" };
    },
    ({ domain }) => used.push(domain),
    () => missed++,
  );
  await settle();
  assert.deepEqual([asked, missed, used.length], [1, 1, 0]);

  t.mock.timers.tick(29_999);
  await settle();
  assert.equal(asked, 1);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual([asked, missed, used.length], [2, 2, 0]);

  t.mock.timers.tick(30_000);
  await settle();
  assert.deepEqual([asked, missed, used], [3, 2, ["mac.tail0000.ts.net"]]);

  t.mock.timers.tick(DAY - 1);
  await settle();
  assert.equal(asked, 3);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual([asked, used.length], [4, 2]);
});
