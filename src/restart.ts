import { execFile } from "node:child_process";
import { unwatchFile, watchFile } from "node:fs";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Calls `moved` once, with the old and new commit, when the git checkout at `folder` points its HEAD at another
 * commit: a merge, pull or commit made there. Commits in the checkout's other worktrees leave its HEAD alone.
 * Resolves to false, watching nothing, when `folder` is not a git checkout or `git` is not on the PATH.
 */
export async function watchCheckout(
  folder: string,
  moved: (from: string, to: string) => void,
  intervalMs = 2000,
): Promise<boolean> {
  const git = async (...args: string[]) => (await run("git", ["-C", folder, ...args])).stdout.trim();
  let from: string;
  let reflog: string;
  try {
    from = await git("rev-parse", "HEAD");
    reflog = await git("rev-parse", "--path-format=absolute", "--git-path", "logs/HEAD");
  } catch {
    return false;
  }
  // Git appends to HEAD's reflog only after the working tree and the ref are written, so the new code is all on
  // disk by then. Polled by stat rather than fs.watch: git may replace the file (reflog expiry), which ends a
  // watch on the old file but not a poll of the path. A reflog change that leaves HEAD where it was is ignored.
  let done = false;
  const changed = async () => {
    const to = await git("rev-parse", "HEAD").catch(() => from);
    if (done || to === from) return;
    done = true;
    unwatchFile(reflog, changed);
    moved(from, to);
  };
  watchFile(reflog, { interval: intervalMs, persistent: false }, changed);
  return true;
}
