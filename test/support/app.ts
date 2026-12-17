/** The app against the stand-in `infinitary-axi`, with what the stand-in was told. */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Decision } from "../../src/access.ts";
import { createApp, type Options } from "../../src/app.ts";
import { axi } from "../../src/axi.ts";
import { sampleState } from "../sample.ts";

const standin = fileURLToPath(new URL("../standin/infinitary-axi.mjs", import.meta.url));
export const key = "abcd-efgh-jkmn-pqrs";

export function setUp(
  decision: (signedIn: boolean) => Decision = () => ({ allow: true, via: "tailnet" }),
  folder = mkdtempSync(join(tmpdir(), "infinitary-web-")),
  code?: string,
  push?: Options["push"],
) {
  const file = join(folder, "state.json");
  const write = (state: object) => writeFileSync(file, JSON.stringify(state));
  // Another server on the same folder is a restart: what the stand-in holds stays.
  if (!existsSync(file) || code === undefined) write(sampleState());
  process.env.STANDIN_STATE = file;
  const logged: string[] = [];
  const { app, token, stop } = createApp({
    push,
    axi: axi(standin), taskRoot: folder, doorFolder: join(folder, "local-door"),
    lanKey: key, gate: async (_c, signedIn) => decision(signedIn), code,
    log: (line) => logged.push(line),
  });
  const headers = { host: "mac:8443", origin: "https://mac:8443", "x-axr-token": token };
  const post = (path: string, data: unknown, extra: Record<string, string> = {}) =>
    app.request(path, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json", ...extra },
      body: JSON.stringify(data),
    });
  const lines = (name: string) =>
    existsSync(name) ? readFileSync(name, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  const sent = (): string[][] => lines(`${file}.log`);
  const inputs = (): { channel: string; values: unknown[]; path: string; mode: number }[] => lines(`${file}.inputs`);
  const reading = new Set(["inf:conversation:thread"]);
  /** The commands that change something in Infinitary. */
  const changes = () =>
    sent().filter(
      (argv) =>
        argv[0] === "say" ||
        (argv[0] === "card" && ["act", "reply"].includes(argv[1] ?? "")) ||
        (argv[0] === "api" && argv.includes("--input") && !reading.has(argv[1] ?? "")),
    );
  return { app, token, post, sent, inputs, changes, file, write, logged, stop };
}

/** The page's event stream; `until` forgets what it heard before, so each wait asks for a new event. */
export async function listen(app: ReturnType<typeof setUp>["app"], after: (stop: () => Promise<void>) => void) {
  const events = (await app.request("/events")).body!.getReader();
  // A stream left open keeps the watch loop, and so a failed test's process, running.
  after(() => events.cancel());
  let heard = "";
  return {
    heard: () => heard,
    async until(name: string) {
      heard = "";
      const late = setTimeout(() => void events.cancel(), 5000);
      while (!heard.includes(`event: ${name}\n`)) {
        const { value, done } = await events.read();
        if (done) throw new Error(`no ${name} event within five seconds, only: ${heard}`);
        heard += new TextDecoder().decode(value);
      }
      clearTimeout(late);
    },
  };
}
