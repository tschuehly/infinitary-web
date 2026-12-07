// Lab only, never committed: the real server code against the stand-in, with
// every infinitary-axi call timed. AXI_MODE=door first sends each call
// through the scratch door's launcher round trip (shell, curl TLS, lsof, ps).
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { resolve } from "node:path";
import { serve } from "@hono/node-server";
import { createApp } from "../src/app.ts";
import { axi } from "../src/axi.ts";
import { sampleState } from "../test/sample.ts";

const lab = process.env.LAB_DIR!;
const state = process.env.STANDIN_STATE!;
const command = process.env.AXI_MODE === "door" ? resolve("lab/axi-door.sh") : resolve("test/standin/infinitary-axi.mjs");

const plan = sampleState().cards[0];
export function labState(count: number, nonce = "") {
  const base = sampleState();
  const cards = Array.from({ length: count }, (_, i) => ({
    ...plan,
    id: `card-${i}-plan${nonce}`,
    title: `Plan ${i}: a phone-sized web app for your cards`,
    taskId: `task-${i}`,
    offerId: `offer-${i}${nonce}`,
    lifecycleId: `life-${i}`,
    createdAt: 1796509719240 - i * 1000,
  }));
  const tasks = Array.from({ length: Number(process.env.BOARD_TASKS ?? 2) }, (_, i) => ({ id: `task-${i}`, key: `DEMO-${i}` }));
  return { ...base, cards, board: { ...base.board, tasks }, threads: {} };
}

const t0 = performance.now();
type Row = { call: string; start: number; end: number };
let rows: Row[] = [];
let revision = 0;
const real = axi(command);
const timed = Object.fromEntries(
  Object.entries(real).map(([name, fn]) => [
    name,
    async (...args: unknown[]) => {
      const start = performance.now() - t0;
      try {
        return await (fn as (...a: unknown[]) => Promise<unknown>)(...args);
      } finally {
        if (name !== "watch") rows.push({ call: name, start, end: performance.now() - t0 });
      }
    },
  ]),
) as unknown as typeof real;

const { app } = createApp({ axi: timed, lanKey: "lab-only-key", gate: async () => ({ allow: true, via: "tailnet" }) });
const requests: { path: string; method: string; start: number; end: number }[] = [];
serve(
  {
    createServer,
    serverOptions: { key: readFileSync(`${lab}/door.key`), cert: readFileSync(`${lab}/door.crt`) },
    hostname: "127.0.0.1",
    port: Number(process.env.LAB_PORT ?? 18790),
    async fetch(request, env) {
      const url = new URL(request.url);
      if (url.pathname === "/__lab/reset") {
        // The stand-in's watch polls the revision once a second; the app would announce the change at once.
        revision += 1;
        writeFileSync(state, JSON.stringify({ ...labState(Number(url.searchParams.get("cards") ?? 6), url.searchParams.get("nonce") ?? ""), revision }));
        await new Promise((done) => setTimeout(done, 1300));
        rows = [];
        requests.length = 0;
        return new Response(String(performance.now() - t0));
      }
      if (url.pathname === "/__lab/log") return Response.json({ now: performance.now() - t0, rows, requests });
      const start = performance.now() - t0;
      const response = await app.fetch(request, env);
      if (url.pathname !== "/events") requests.push({ path: url.pathname, method: request.method, start, end: performance.now() - t0 });
      return response;
    },
  },
  () => console.log("lab ready"),
);
