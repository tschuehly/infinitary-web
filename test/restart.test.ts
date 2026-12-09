import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { watchCheckout } from "../src/restart.ts";

// The ask: the service restarts by itself when a change merges into its checkout. Infinitary merges with user
// hooks off (core.hooksPath=/dev/null), which is why a post-merge hook cannot do this.
test("a merge into the checkout reports the old and new commit", { timeout: 10000 }, async (t) => {
  const repo = mkdtempSync(join(tmpdir(), "web-restart-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "core.hooksPath=/dev/null", ...args], {
      encoding: "utf8",
    }).trim();
  git("init", "--quiet", "--initial-branch=main");
  writeFileSync(join(repo, "page.html"), "<p>before</p>\n");
  git("add", "page.html");
  git("commit", "--quiet", "-m", "first");
  const before = git("rev-parse", "HEAD");
  git("switch", "--quiet", "-c", "inf/change");
  writeFileSync(join(repo, "page.html"), "<p>after</p>\n");
  git("commit", "--quiet", "-am", "change");
  git("switch", "--quiet", "main");

  const reported = Promise.withResolvers<[string, string]>();
  assert.equal(await watchCheckout(repo, (from, to) => reported.resolve([from, to]), 20), true);
  git("merge", "--quiet", "--no-ff", "-m", "integrate task work", "inf/change");

  assert.deepEqual(await reported.promise, [before, git("rev-parse", "HEAD")]);
});

