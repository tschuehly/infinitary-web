/**
 * The way in through a Cloudflare tunnel. cloudflared runs on this computer, so
 * its requests arrive over loopback, which proves nothing: each one must carry
 * the token Cloudflare Access signed for the owner.
 */
import { createPublicKey, type KeyObject, verify } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { serve } from "@hono/node-server";
import type { Context, Hono } from "hono";
import type { Decision } from "./access.ts";

export type CloudflareSettings = {
  hostname: string;
  /** The Zero Trust team name, the first label of `<team>.cloudflareaccess.com`. */
  team: string;
  /** The Access application's audience tag. */
  aud: string;
  email: string;
  port: number;
};

type Check = (host: string | undefined, token: string | undefined) => Promise<Decision>;
type Gate = (c: Context, signedIn: boolean) => Promise<Decision>;
/** Set on requests of the tunnel's listener only. */
type Bindings = { incoming: IncomingMessage; access?: Check };

/** A missing or misshapen field stops the start: a check against nothing could let a token through. */
export function cloudflareSettings(block: unknown): CloudflareSettings {
  const given = (block ?? {}) as Record<string, unknown>;
  const text = (name: string) => {
    const value = given[name];
    if (typeof value !== "string" || !value.trim()) throw new Error(`cloudflare.${name} is missing in the config`);
    return value.trim();
  };
  const port = given.port ?? 8480;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("cloudflare.port must be a port number");
  const team = text("team");
  // It becomes part of the address the signing keys are read from.
  if (!/^[a-z0-9-]+$/i.test(team))
    throw new Error("cloudflare.team is the team name alone, without .cloudflareaccess.com");
  return { hostname: text("hostname").toLowerCase(), team: team.toLowerCase(), aud: text("aud"), email: text("email"), port };
}

function decoded(part: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export function cloudflareAccess(settings: CloudflareSettings, fetcher: typeof fetch = fetch): Check {
  const issuer = `https://${settings.team}.cloudflareaccess.com`;
  let keys = new Map<string, KeyObject>();
  let reading: Promise<void> | undefined;

  async function readKeys() {
    const answer = await fetcher(`${issuer}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(10_000) });
    if (!answer.ok) throw new Error("the certs address refused");
    const { keys: listed } = (await answer.json()) as { keys: (JsonWebKey & { kid: string })[] };
    keys = new Map(listed.map((key) => [key.kid, createPublicKey({ key, format: "jwk" })]));
  }

  /** Cloudflare rotates its keys, so an unknown id reads the list again. */
  async function keyFor(kid: string) {
    if (!keys.has(kid)) await (reading ??= readKeys().finally(() => (reading = undefined)));
    return keys.get(kid);
  }

  const no = (reason: string): Decision => ({ allow: false, reason });

  return async (host, token) => {
    if (host?.toLowerCase() !== settings.hostname) return no("another host name");
    if (!token) return no("no Access token");
    const parts = token.split(".");
    const [head = "", body = "", signature = ""] = parts;
    const header = decoded(head);
    const claims = decoded(body);
    if (parts.length !== 3 || !header || !claims || header.alg !== "RS256" || typeof header.kid !== "string")
      return no("unreadable Access token");

    let key: KeyObject | undefined;
    try {
      key = await keyFor(header.kid);
    } catch {
      return no("the team's signing keys could not be read");
    }
    if (!key || !verify("RSA-SHA256", Buffer.from(`${head}.${body}`), key, Buffer.from(signature, "base64url")))
      return no("the Access token's signature does not verify");

    const now = Date.now() / 1000;
    if (claims.iss !== issuer) return no("an Access token of another team");
    if (!Array.isArray(claims.aud) || !claims.aud.includes(settings.aud))
      return no("an Access token for another application");
    if (typeof claims.exp !== "number" || now >= claims.exp) return no("an expired Access token");
    if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || now < claims.nbf))
      return no("an Access token that is not valid yet");
    if (typeof claims.email !== "string" || claims.email.toLowerCase() !== settings.email.toLowerCase())
      return no("signed in as someone else");
    return { allow: true, via: "cloudflare" };
  };
}

/** Asks Access about the tunnel listener's requests, and `otherwise` about all others. */
export function behindAccess(otherwise: Gate): Gate {
  return (c, signedIn) => {
    const { access } = c.env as Bindings;
    return access
      ? access(c.req.header("host"), c.req.header("cf-access-jwt-assertion"))
      : otherwise(c, signedIn);
  };
}

/** Plain HTTP on loopback: only cloudflared, on this computer, is meant to connect. */
export function serveCloudflare(app: Pick<Hono, "fetch">, access: Check, port: number, listening?: () => void) {
  return serve(
    { fetch: (request, env) => app.fetch(request, Object.assign(env, { access })), port, hostname: "127.0.0.1" },
    listening,
  );
}
