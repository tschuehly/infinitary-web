import type { Context, MiddlewareHandler } from "hono";
import { routePath } from "hono/route";
import { AxiFailure } from "./axi.ts";

// The gate can stop a request before the handler runs. Look up the last matched route
// template, never the URL, the submitted button id or the body (which may be a file).
const submissions = new Map([
  ["/cards/:id/act", "press"],
  ["/cards/:id/keep", "keep"],
  ["/cards/:id/done", "note"],
  ["/cards/:id/reply", "reply"],
  ["/cards/:id/aside", "aside"],
  ["/say", "message"],
  ["/admin/requests/:id/:what", "admin"],
  ["/signin", "sign-in"],
]);

function actionOf(c: Context) {
  const route = routePath(c, -1);
  if (c.req.method === "POST") return submissions.get(route) ?? "other";
  if (c.req.method !== "GET" && c.req.method !== "HEAD") return "other";
  switch (route) {
    case "/cards/:id/thread": return "thread-read";
    case "/cards/:id/fragment": return "card-read";
    case "/fragments/tasks/:key":
    case "/tasks/:key": return "task-read";
    case "/downloads/:scope/:owner/:id": return "download";
    default: return "read";
  }
}

// The command uses REFUSED for multiple causes. Only recognize its known wording;
// even a code or exception name from outside the server can contain private text.
export function commandReason(failure: AxiFailure) {
  switch (failure.code) {
    case "CARD_UNAVAILABLE": return "unavailable";
    case "NO_CHANNEL": return "connection";
    case "WRONG_PROTOCOL": return "protocol";
    case "BAD_ANSWER": return "bad-response";
    case "BUSY": return "busy";
    case "VALIDATION_ERROR": return "invalid";
    case "REFUSED": {
      const text = failure.message;
      if (text.startsWith("This card changed ")) return "changed";
      if (text.startsWith("This choice is not ready.")) return "not-ready";
      if (text.startsWith("No open card ") || text === "This choice is not available. Its task is no longer open." ||
          /^Card "[^"]+" is closed; its thread takes no more replies\.$/.test(text)) return "closed";
      if (text.startsWith("This action changed or still waits") || text.startsWith("This choice is not offered")) return "unavailable";
      return "refused";
    }
    default: return "command";
  }
}

export type FailureEnv = {
  Variables: {
    failureReason?: "origin" | "stale-page" | "read-only" | "attachment";
    fileFailure?: ReturnType<typeof commandReason>;
  };
};

function reasonOf(c: Context<FailureEnv>, action: string) {
  if (c.error instanceof AxiFailure) return commandReason(c.error);
  if (c.error) return c.error instanceof SyntaxError ? "invalid" : "internal";
  const reason = c.get("failureReason");
  if (reason) return reason;
  switch (c.res.status) {
    case 400: return "invalid";
    case 401: return "sign-in";
    case 403: return "access";
    case 404: return action === "thread-read" || action === "card-read" ? "unavailable" : "not-found";
    case 409: return "refused";
    case 413: return "too-large";
    case 502: return "connection";
    default: return "internal";
  }
}

// Count the final response once, including gate refusals, body limits and errors handled by onError.
// A missing file list is a separate failure only if the task itself loaded.
export function logFailures(log: (line: string) => void): MiddlewareHandler<FailureEnv> {
  return async (c, next) => {
    await next();
    if (c.res.status >= 400) {
      const action = actionOf(c);
      log(`failed action=${action} reason=${reasonOf(c, action)}`);
    } else {
      const files = c.get("fileFailure");
      if (files) log(`failed action=task-files reason=${files}`);
    }
  };
}
