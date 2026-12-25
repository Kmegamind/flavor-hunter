// The guard the local eval scripts share (eval:score #99, eval:regression #246): a file that holds private answers
// or labels must not sit inside the repo where git would commit it. Paths outside the repo, and paths git ignores
// (data/staging/ is), are allowed.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

export function git(args: readonly string[]): { status: number | null; stdout: string } {
  const r = spawnSync("git", ["-C", REPO, ...args], { encoding: "utf8" });
  return { status: r.status, stdout: (r.stdout ?? "").trim() };
}

/**
 * The refusal message for a path inside the repo that git does not ignore, or null when the path is allowed. Reads
 * nothing from the file itself.
 */
export function notIgnoredMessage(file: string): string | null {
  const rel = path.relative(REPO, file);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null; // outside the repo
  if (git(["check-ignore", "-q", "--no-index", rel]).status === 0) return null;
  return `${rel} is inside the repo and not git-ignored; use a path under data/staging/ or outside the repo`;
}
