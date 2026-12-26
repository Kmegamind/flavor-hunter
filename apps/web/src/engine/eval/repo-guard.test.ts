// Issue #280 (AC-12-21, #246 review follow-ups): the shared repo guard of the local eval scripts
// (apps/web/scripts/repo-guard.ts, used by eval:score and eval:regression). A file with private answers or labels
// must never sit where git would commit it.
//
// Two edge cases, fixed to match the pipeline's Python guard (flavor_pipeline.study_export.check_output_path, which
// runs `git check-ignore -q <path>` and so honours the index):
//   1. a TRACKED file under an ignored folder is refused: git commits changes to a tracked file even when its folder
//      is ignored (`check-ignore --no-index` calls it ignored, which is the bug);
//   2. an in-repo name that starts with `..` (`..notes/x.csv`) is inside the repo: only a real `..` path segment
//      leaves the repo.
//
// Case 1 needs a tracked file under an ignored folder, which the real repo does not have, so it runs on a throwaway
// git repository in the temp folder: a copy of repo-guard.ts at the same relative path (apps/web/scripts/), so the
// copy's REPO is the throwaway repository. Nothing is committed anywhere; `git add -f` only puts the file in that
// repository's index. Every file is synthetic.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { REPO, notIgnoredMessage } from "../../../scripts/repo-guard";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GUARD = path.resolve(HERE, "../../../scripts/repo-guard.ts");

let tmpRepo = "";

function git(args: readonly string[]) {
  const r = spawnSync("git", ["-C", tmpRepo, "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
}

/** The guard's answer for `file`, from the copy of repo-guard.ts inside the throwaway repository. */
function guardInTmpRepo(file: string): string | null {
  const copy = path.join(tmpRepo, "apps", "web", "scripts", "repo-guard.ts");
  const script =
    `const { notIgnoredMessage } = await import(${JSON.stringify(copy)});` +
    `process.stdout.write(JSON.stringify(notIgnoredMessage(${JSON.stringify(file)})));`;
  const r = spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--input-type=module", "-e", script], {
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`guard copy failed: ${r.stderr}`);
  return JSON.parse(r.stdout) as string | null;
}

beforeAll(() => {
  // realpath: on macOS the temp folder is a symlink (/var -> /private/var); the guard compares resolved paths.
  tmpRepo = realpathSync(mkdtempSync(path.join(tmpdir(), "fh-repo-guard-")));
  git(["init", "-q"]);
  mkdirSync(path.join(tmpRepo, "apps", "web", "scripts"), { recursive: true });
  copyFileSync(GUARD, path.join(tmpRepo, "apps", "web", "scripts", "repo-guard.ts"));
  writeFileSync(path.join(tmpRepo, ".gitignore"), "private/\n..hidden/\n");
  mkdirSync(path.join(tmpRepo, "private"), { recursive: true });
  writeFileSync(path.join(tmpRepo, "private", "tracked.csv"), "synthetic\n");
  git(["add", "-f", "private/tracked.csv"]);
}, 30_000);

afterAll(() => {
  if (tmpRepo) rmSync(tmpRepo, { recursive: true, force: true });
});

describe("repo guard: a tracked file under an ignored folder is refused (as the Python guard does)", () => {
  it("precondition: the copy's repository is the throwaway one", () => {
    expect(guardInTmpRepo(path.join(tmpRepo, "notes.csv"))).toMatch(/inside the repo and not git-ignored/);
  });

  it("refuses the tracked file private/tracked.csv although its folder is git-ignored", () => {
    const msg = guardInTmpRepo(path.join(tmpRepo, "private", "tracked.csv"));
    expect(msg).not.toBeNull();
    expect(msg).toMatch(/private\/tracked\.csv/);
  });

  it("control: an untracked file in the same ignored folder is allowed", () => {
    expect(guardInTmpRepo(path.join(tmpRepo, "private", "new.csv"))).toBeNull();
  });

  it("control: a path outside the repository is allowed", () => {
    expect(guardInTmpRepo(path.join(path.dirname(tmpRepo), "elsewhere", "labels.json"))).toBeNull();
  });
});

describe("repo guard: an in-repo name that starts with `..` is inside the repo", () => {
  it("refuses `..notes/x.csv` inside this repo (not git-ignored)", () => {
    const file = path.join(REPO, "..notes", "x.csv");
    const msg = notIgnoredMessage(file);
    expect(msg).not.toBeNull();
    expect(msg).toMatch(/inside the repo and not git-ignored/);
  });

  it("refuses a file named `..labels.json` at the repo root", () => {
    expect(notIgnoredMessage(path.join(REPO, "..labels.json"))).toMatch(/inside the repo and not git-ignored/);
  });

  it("in the throwaway repository: `..notes/x.csv` is refused, `..hidden/x.csv` (git-ignored) is allowed", () => {
    expect(guardInTmpRepo(path.join(tmpRepo, "..notes", "x.csv"))).toMatch(/inside the repo and not git-ignored/);
    expect(guardInTmpRepo(path.join(tmpRepo, "..hidden", "x.csv"))).toBeNull();
  });

  it("control: a real parent path (`../x.csv` from the repo) is still outside", () => {
    expect(notIgnoredMessage(path.join(REPO, "..", "fh-outside-the-repo.csv"))).toBeNull();
  });

  it("control: a git-ignored path inside this repo is still allowed", () => {
    expect(notIgnoredMessage(path.join(REPO, "data", "staging", "regression", "labels.json"))).toBeNull();
  });
});
