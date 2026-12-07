// A scratch stand-in for Infinitary's local door: TLS 1.3 on loopback, and per
// request the same caller check the app runs on a Mac (lsof for the client
// end, then the whole process table from ps), then a canned answer.
// Nothing here talks to the installed app.
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { join } from "node:path";

const here = process.env.LAB_DIR;
const log = join(here, "door-timings.jsonl");
const run = (cmd, args) =>
  new Promise((resolve) => {
    const t = performance.now();
    execFile(cmd, args, { env: { ...process.env, LC_ALL: "C" }, maxBuffer: 16 * 1024 * 1024, timeout: 10_000 }, () =>
      resolve(performance.now() - t),
    );
  });

const server = createServer(
  { key: readFileSync(join(here, "door.key")), cert: readFileSync(join(here, "door.crt")), minVersion: "TLSv1.3" },
  async (req, res) => {
    const t0 = performance.now();
    const clientPort = req.socket.remotePort;
    const lsof = await run("/usr/sbin/lsof", [`-iTCP@127.0.0.1:${clientPort}`, "-sTCP:ESTABLISHED", "-F", "pn"]);
    const ps = await run("/bin/ps", ["-axo", "pid=,ppid=,pgid=,time=,rss=,lstart=,stat="]);
    req.resume();
    req.on("end", () => {
      writeFileSync(log, `${JSON.stringify({ lsof, ps, door: performance.now() - t0 })}\n`, { flag: "a" });
      res.end('0\n{"ok":true}');
    });
  },
);
server.listen(0, "127.0.0.1", () => {
  writeFileSync(join(here, "door.address"), `127.0.0.1:${server.address().port}`);
  console.log(`door on ${server.address().port}`);
});
