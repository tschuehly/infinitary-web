import { spawn, type ChildProcess } from "node:child_process";
import { watch } from "node:fs";
import { resolve } from "node:path";

if (!process.env.PREVIEW_STATE) throw new Error("Set PREVIEW_STATE to a disposable state file");
let child: ChildProcess | undefined;
let revision = 0;
let restarting = false;
let pending = false;
let timer: NodeJS.Timeout | undefined;
let needsRestart = false;
function start() {
  child = spawn(process.execPath, ["dev/server.ts"], { stdio: ["inherit", "inherit", "inherit", "ipc"], env: { ...process.env, PREVIEW_REVISION: String(++revision) } });
  child.on("message", (message) => { if (message === "ready") { restarting = false; console.log(`Preview ready at ${process.env.PREVIEW_CERT ? "https" : "http"}://${process.env.PREVIEW_LAN_ADDRESS ?? "127.0.0.1"}:${process.env.PREVIEW_PORT ?? 18764}/`); if (pending) { pending = false; restart(); } } });
  child.on("exit", (code, signal) => { if (!restarting) { console.error(`Preview server exited: ${code ?? signal}`); process.exitCode = 1; stop(); } });
}
function restart() {
  if (restarting) { pending = true; return; }
  restarting = true;
  const previous = child;
  if (!previous) return start();
  previous.once("exit", start);
  previous.kill("SIGTERM");
}
const watchers = ["src", "public", "dev"].map((dir) => watch(resolve(dir), { recursive: true }, (_event, file) => {
  if (!file || !/\.(ts|html|css|js)$/.test(file.toString())) return;
  clearTimeout(timer);
  const asset = dir === "public" && /\.(css|js)$/.test(file.toString());
  needsRestart ||= !asset;
  timer = setTimeout(() => {
    const restartRequired = needsRestart;
    needsRestart = false;
    if (!restartRequired && !restarting) child?.send(String(++revision));
    else restart();
  }, 50);
}));
function stop() { watchers.forEach((one) => one.close()); child?.kill("SIGTERM"); }
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
start();
