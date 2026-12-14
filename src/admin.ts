/**
 * The Mac's admin approval service (tschuehly-config `hosts/mac/admin-approval`), which lists the programs the
 * crew asked to run as root and runs one only after an approval its own Cloudflare Access check accepts.
 * This server lists its requests and, while the service has no approval site of its own, relays the owner's
 * decision with the browser request's own Access token, which it never keeps.
 */

export type AdminRequest = {
  id: string;
  argv: string[];
  cwd: string;
  reason: string;
  task: string;
  requestedAt: number;
  /** What the owner read; the service refuses a decision on anything else. */
  digest: string;
  /** Present once the service has an approval site: the only place that decides then. */
  approveUrl?: string;
};

export type Decision = { ok: true } | { ok: false; status: number; error: string };

export type Admin = {
  list(): Promise<AdminRequest[]>;
  decide(id: string, what: "approve" | "refuse", digest: string, accessToken: string): Promise<Decision>;
};

const text = (value: unknown) => (typeof value === "string" ? value : "");

function requestOf(value: unknown): AdminRequest | undefined {
  const one = (value ?? {}) as Record<string, unknown>;
  if (typeof one.id !== "string" || typeof one.digest !== "string" || typeof one.requestedAt !== "number") return undefined;
  if (!Array.isArray(one.argv) || !one.argv.every((part) => typeof part === "string")) return undefined;
  // A link the service names is followed by the owner's browser, so only a plain https address is kept.
  const link = typeof one.approveUrl === "string" && /^https:\/\/[^\s"'<>]+$/.test(one.approveUrl) ? one.approveUrl : undefined;
  return {
    id: one.id,
    argv: one.argv as string[],
    cwd: text(one.cwd),
    reason: text(one.reason),
    task: text(one.task),
    requestedAt: one.requestedAt,
    digest: one.digest,
    ...(link ? { approveUrl: link } : {}),
  };
}

export function adminService(base: string, fetcher: typeof fetch = fetch): Admin {
  return {
    async list() {
      const answer = await fetcher(`${base}/requests`, { signal: AbortSignal.timeout(5_000) });
      if (!answer.ok) throw new Error("the admin service refused the list");
      const { requests } = (await answer.json()) as { requests?: unknown };
      return (Array.isArray(requests) ? requests : []).flatMap((one) => requestOf(one) ?? []);
    },
    async decide(id, what, digest, accessToken) {
      let answer: Response;
      try {
        answer = await fetcher(`${base}/requests/${id}/${what}`, {
          method: "POST",
          headers: { "content-type": "application/json", "cf-access-jwt-assertion": accessToken },
          body: JSON.stringify({ digest }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        return { ok: false, status: 502, error: "The admin service is not reachable." };
      }
      if (answer.ok) return { ok: true };
      const failure = (await answer.json().catch(() => ({}))) as { error?: unknown };
      return { ok: false, status: answer.status, error: text(failure.error) || "The admin service refused." };
    },
  };
}

/** The sign-in time (`iat`, in seconds) of an Access token the gate has already verified. */
export function signedInAt(accessToken: string | undefined): number | undefined {
  try {
    const claims = JSON.parse(Buffer.from(accessToken?.split(".")[1] ?? "", "base64url").toString("utf8"));
    return typeof claims.iat === "number" ? claims.iat : undefined;
  } catch {
    return undefined;
  }
}
