import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createHmac, createPublicKey, verify } from "node:crypto";

// RFC 8291 §5: these published example keys let the receiver check the real encrypted bytes without a phone account.
const rfc8291Example = {
  shared: "BTBZMqHH6r4Tts7J_aSIgg",
  publicPoint: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  scalar: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
};
export const phone = {
  endpoint: "https://fcm.googleapis.com/fcm/send/JzLQ3raZJfFBR0aqvOMsLrt54w4rJUsV",
  keys: { auth: rfc8291Example.shared, p256dh: rfc8291Example.publicPoint },
};
const decode = (text: string) => Buffer.from(text, "base64url");
const mac = (key: Buffer, ...parts: (string | Buffer)[]) => {
  const h = createHmac("sha256", key);
  for (const part of parts) h.update(part);
  return h.digest();
};

/** Receiver side, using the individual extract and expand steps in RFC 8291 appendix A. */
export function receive(request: RequestInit, key: string) {
  const headers = new Headers(request.headers);
  assert.equal(request.method, "POST");
  assert.equal(request.redirect, "error");
  assert.equal(headers.get("content-encoding"), "aes128gcm");
  const [, head, claims, signature, publicKey] = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(headers.get("authorization") ?? "")!;
  assert.equal(publicKey, key);
  const point = decode(key);
  const verifier = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") } });
  assert.ok(verify("sha256", Buffer.from(`${head}.${claims}`), { key: verifier, dsaEncoding: "ieee-p1363" }, decode(signature!)));
  const { aud, exp } = JSON.parse(decode(claims!).toString());
  assert.equal(aud, "https://fcm.googleapis.com");
  assert.ok(exp > Date.now() / 1000 && exp <= Date.now() / 1000 + 86400);
  const bytes = request.body as Buffer;
  const receiver = createECDH("prime256v1");
  receiver.setPrivateKey(decode(rfc8291Example.scalar));
  const sender = bytes.subarray(21, 86);
  const prk = mac(decode(phone.keys.auth), receiver.computeSecret(sender));
  const input = mac(prk, "WebPush: info\0", receiver.getPublicKey(), sender, "\x01");
  const secret = mac(bytes.subarray(0, 16), input);
  const content = mac(secret, "Content-Encoding: aes128gcm\0\x01").subarray(0, 16);
  const nonce = mac(secret, "Content-Encoding: nonce\0\x01").subarray(0, 12);
  const decipher = createDecipheriv("aes-128-gcm", content, nonce);
  decipher.setAuthTag(bytes.subarray(-16));
  const plain = Buffer.concat([decipher.update(bytes.subarray(86, -16)), decipher.final()]);
  assert.equal(plain.at(-1), 2);
  return JSON.parse(plain.subarray(0, -1).toString());
}
