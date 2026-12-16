import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "node:tls";
import { WebSocket } from "ws";
import { PROTOCOL_MAJOR } from "./axi.ts";
import type { KeepInput } from "./secrets.ts";

type Result = { kept: boolean; words?: string };
// Infinitary's frame limit: unrelated pushes can be much larger than the keep result.
const MAX_FRAME_BYTES = 64 * 1024 * 1024;
const closed = { kept: false, words: "Infinitary is closed on the Mac. Open it and try again." };
const refused = { kept: false, words: "Could not connect to Secrets on the Mac. Check Infinitary there." };
const uncertain = { kept: false, words: "No confirmation from the Mac. Check Secrets there before saving again." };

/** A single-use client of the local door. No command, general channel selector, or retry after a lost result. */
export async function keepSecrets(folder: string, input: KeepInput): Promise<Result> {
  const read = async (name: string) => (await readFile(join(folder, name), "utf8")).trim();
  const door = await Promise.all([read("address"), read("pin"), read("key")]).catch((error: NodeJS.ErrnoException) =>
    error.code === "ENOENT" ? closed : refused);
  if (!Array.isArray(door)) return door;
  const [address, pin, key] = door;
  const port = Number(/^127\.0\.0\.1:([1-9]\d{0,4})$/.exec(address)?.[1]);
  if (!port || port > 65535 || !/^[a-f0-9]{64}$/.test(key)) return refused;

  return new Promise((resolve) => {
    // The local certificate is self-signed. Authenticate its public key *before* handing ws the upgrade header.
    const socket = connect({ host: "127.0.0.1", port, minVersion: "TLSv1.3", maxVersion: "TLSv1.3", rejectUnauthorized: false });
    let ws: WebSocket | undefined;
    let sent = false;
    let done = false;
    function finish(result: Result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      ws?.terminate();
      socket.destroy();
      resolve(result);
    }
    const fail = () => finish(sent ? uncertain : refused);
    const timer = setTimeout(fail, 15_000);
    socket.on("error", fail).on("close", fail);
    socket.once("secureConnect", () => {
      if (done) return;
      try {
        const spki = socket.getPeerX509Certificate()?.publicKey.export({ type: "spki", format: "der" });
        if (!spki || createHash("sha256").update(spki).digest("base64url") !== pin) return fail();
        const client = new WebSocket(`wss://${address}/connection`, {
          createConnection: () => socket,
          headers: { "x-infinitary-local-key": key },
          perMessageDeflate: false,
          maxPayload: MAX_FRAME_BYTES,
        });
        ws = client;
        let parts: { remaining: number; text: string } | undefined;
        client.on("error", fail).on("close", fail);
        client.once("open", () => client.send(JSON.stringify({ t: "hello", protocolVersion: `${PROTOCOL_MAJOR}.0.0`, changes: ["secrets-ask"] })));
        client.on("message", (data, binary) => {
          if (done) return;
          try {
            if (binary) return fail();
            // Protocol 16 can split even the welcome across consecutive text messages after a byte-count header.
            const text = data.toString();
            if (parts) {
              parts.remaining -= Buffer.byteLength(text);
              if (!text || parts.remaining < 0) return fail();
              parts.text += text;
              if (parts.remaining) return;
            }
            const frame = JSON.parse(parts?.text ?? text);
            if (!parts && frame.t === "parts") {
              if (!Number.isInteger(frame.bytes) || frame.bytes < 1 || frame.bytes > MAX_FRAME_BYTES) return fail();
              parts = { remaining: frame.bytes, text: "" };
              return;
            }
            parts = undefined;
            if (!sent) {
              if (frame.t !== "welcome" || frame.access !== "full" || typeof frame.protocolVersion !== "string" ||
                  !/^\d+\.\d+\.\d+$/.test(frame.protocolVersion) || Number.parseInt(frame.protocolVersion, 10) !== PROTOCOL_MAJOR ||
                  !Array.isArray(frame.changes) || !frame.changes.includes("secrets-ask")) return fail();
              sent = true;
              client.send(JSON.stringify({ t: "invoke", id: 1, channel: "inf:secrets:keep", args: [input] }));
              return;
            }
            // Live updates can arrive between welcome and the answer. Never forward a push or a raw error.
            if (frame.t === "push" || frame.t === "live") return;
            if (frame.t !== "result" || frame.id !== 1 || frame.ok !== true) return fail();
            const { kept, words } = frame.value;
            if (kept === true) return finish({ kept: true });
            if (kept !== false) return fail();
            const safe = typeof words === "string" && words && !input.values.some(({ value }) => words.includes(value));
            finish({ kept: false, words: safe ? words : "Infinitary could not save these values. Check Secrets on the Mac." });
          } catch {
            fail();
          }
        });
      } catch {
        fail();
      }
    });
  });
}
