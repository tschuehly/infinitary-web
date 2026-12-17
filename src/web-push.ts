import { createCipheriv, createECDH, createHash, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } };
const decode = (value: string) => Buffer.from(value, "base64url");

// A subscription is also an outbound POST destination. Limit it to browser push routes, never a caller's server.
export function subscription(value: unknown): Subscription | undefined {
  const { endpoint, keys } = (value ?? {}) as Partial<Subscription>;
  if (typeof endpoint !== "string" || endpoint.length > 2048 ||
      !/^https:\/\/(?:fcm\.googleapis\.com\/(?:fcm\/send|wp)|updates\.push\.services\.mozilla\.com\/wpush\/v[12])\/[\w:-]+$/.test(endpoint)) return;
  if (typeof keys?.p256dh !== "string" || typeof keys.auth !== "string") return;
  const point = decode(keys.p256dh), auth = decode(keys.auth);
  if (point.length !== 65 || point[0] !== 4 || auth.length !== 16 ||
      point.toString("base64url") !== keys.p256dh || auth.toString("base64url") !== keys.auth) return;
  try {
    const sender = createECDH("prime256v1");
    sender.generateKeys();
    sender.computeSecret(point);
  } catch { return; }
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

/** RFC 8291, one final record. The per-message key must never be the VAPID signing key. */
export function seal(keys: Subscription["keys"], plain: Buffer, salt: Buffer = randomBytes(16), privateKey?: Buffer) {
  const sender = createECDH("prime256v1");
  if (privateKey) sender.setPrivateKey(privateKey);
  else sender.generateKeys();
  const receiver = decode(keys.p256dh), publicKey = sender.getPublicKey();
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), receiver, publicKey]);
  const ikm = hkdfSync("sha256", sender.computeSecret(receiver), decode(keys.auth), info, 32);
  const derive = (name: string, length: number) => hkdfSync("sha256", ikm, salt, `Content-Encoding: ${name}\0`, length);
  const cipher = createCipheriv("aes-128-gcm", derive("aes128gcm", 16), derive("nonce", 12));
  const header = Buffer.from([0, 0, 16, 0, publicKey.length]); // 4096-byte record size, then key length
  const body = Buffer.concat([salt, header, publicKey, cipher.update(plain), cipher.update(Buffer.of(2)), cipher.final(), cipher.getAuthTag()]);
  if (body.length > 4096) throw new RangeError("Push too large");
  return body;
}

function identity(folder: string) {
  const path = join(folder, "vapid.pem");
  if (!existsSync(path)) {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    writeFileSync(path, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
  }
  const key = createPrivateKey(readFileSync(path));
  const { x, y } = key.export({ format: "jwk" });
  return { key, publicKey: Buffer.concat([Buffer.of(4), decode(x!), decode(y!)]).toString("base64url") };
}

const encoded = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64url");

export function webPush(folder: string, request: typeof fetch = fetch) {
  let saved: ReturnType<typeof identity> | undefined;
  const sender = () => saved ??= identity(folder);
  return {
    publicKey: () => sender().publicKey,
    async send(phone: Subscription, payload: object, topic?: string, high = false) {
      const { publicKey, key } = sender();
      const claims = { aud: new URL(phone.endpoint).origin, exp: Math.floor(Date.now() / 1000) + 3600, sub: "mailto:postmaster@localhost" };
      const unsigned = `${encoded({ typ: "JWT", alg: "ES256" })}.${encoded(claims)}`;
      const signature = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
      const headers = new Headers({
        authorization: `vapid t=${unsigned}.${signature}, k=${publicKey}`,
        "content-encoding": "aes128gcm", "content-type": "application/octet-stream",
        ttl: "86400", urgency: high ? "high" : "normal",
      });
      // RFC 8030 limits replacement topics to 32 base64url characters; the encrypted tag stays the full id.
      if (topic) headers.set("topic", /^[\w-]{1,32}$/.test(topic) ? topic : createHash("sha256").update(topic).digest("base64url").slice(0, 32));
      const response = await request(phone.endpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000), headers,
        body: seal(phone.keys, Buffer.from(JSON.stringify(payload))),
      });
      await response.body?.cancel();
      return response.status;
    },
  };
}
