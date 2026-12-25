// Issue #246, AC-12-21: the local runner for the owner's private labels.
//
//   npm run eval:regression -- --labels <labels.json> --catalog <catalog.json>
//
// The owner's labels are private and stay outside the public repo. The runner refuses a labels path inside the repo
// that git would commit, with the same guard as eval:score (scripts/eval-score.ts: `git check-ignore -q --no-index`,
// message "... is inside the repo and not git-ignored ..."), before it reads the file, and then prints nothing else.
// It never runs in CI. Every file these tests write is synthetic.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "../../..");
const REPO = path.resolve(WEB, "../..");
const CANARY = "SYNTHETIC-REGRESSION-CANARY-246";

/** A synthetic labels file inside the repo, in a folder git does not ignore. */
const TRACKED_LABELS = path.join(WEB, "tests", "taste", `regression-labels.synthetic-${process.pid}.json`);
/** A path inside the repo that git ignores (data/staging/ is in .gitignore); the file does not exist. */
const IGNORED_LABELS = path.join(REPO, "data", "staging", "regression", `labels-${process.pid}.json`);
/** A path outside the repo; the file does not exist. */
const OUTSIDE_LABELS = path.join(tmpdir(), `fh-regression-labels-${process.pid}.json`);
const OUTSIDE_CATALOG = path.join(tmpdir(), `fh-regression-catalog-${process.pid}.json`);

function run(args: readonly string[]) {
  const r = spawnSync("npm", ["run", "-s", "eval:regression", "--", ...args], {
    cwd: WEB,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, INIT_CWD: WEB },
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

const REFUSAL = /inside the repo and not git-ignored/;

beforeAll(() => {
  writeFileSync(
    TRACKED_LABELS,
    JSON.stringify({ format: "flavor-hunter-regression-labels/1", note: CANARY, labels: { "synthetic/common": "crave" } }),
  );
});

afterAll(() => {
  rmSync(TRACKED_LABELS, { force: true });
});

describe("AC-12-21 local runner: refuses a labels path git would commit", () => {
  it("precondition: the synthetic in-repo file is not git-ignored, the data/staging path is", () => {
    const check = (p: string) =>
      spawnSync("git", ["-C", REPO, "check-ignore", "-q", "--no-index", path.relative(REPO, p)]).status;
    expect(check(TRACKED_LABELS)).not.toBe(0);
    expect(check(IGNORED_LABELS)).toBe(0);
  });

  it("refuses an absolute in-repo path that is not git-ignored, prints no result and never echoes the file", () => {
    const r = run(["--labels", TRACKED_LABELS, "--catalog", OUTSIDE_CATALOG]);
    expect(r.stderr).toMatch(REFUSAL);
    expect(r.stderr).toContain(path.relative(REPO, TRACKED_LABELS));
    expect(r.status).not.toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stdout + r.stderr).not.toContain(CANARY);
    expect(r.stdout + r.stderr).not.toMatch(/PASS|FAIL/);
  });

  it("refuses the same file given as a path relative to apps/web", () => {
    const r = run(["--labels", path.relative(WEB, TRACKED_LABELS), "--catalog", OUTSIDE_CATALOG]);
    expect(r.stderr).toMatch(REFUSAL);
    expect(r.status).not.toBe(0);
    expect(r.stdout).toBe("");
  });

  it("does not refuse a git-ignored path inside the repo (it stops later: the file does not exist)", () => {
    const r = run(["--labels", IGNORED_LABELS, "--catalog", OUTSIDE_CATALOG]);
    expect(r.stderr).not.toMatch(REFUSAL);
    // It gets past the guard and stops on the missing file, naming it.
    expect(r.stderr).toContain(path.basename(IGNORED_LABELS));
    expect(r.status).not.toBe(0);
    expect(r.stdout).toBe("");
  });

  it("does not refuse a path outside the repo (it stops later: the file does not exist)", () => {
    const r = run(["--labels", OUTSIDE_LABELS, "--catalog", OUTSIDE_CATALOG]);
    expect(r.stderr).not.toMatch(REFUSAL);
    // It gets past the guard and stops on the missing file, naming it.
    expect(r.stderr).toContain(path.basename(OUTSIDE_LABELS));
    expect(r.status).not.toBe(0);
    expect(r.stdout).toBe("");
  });
});

describe("AC-12-21 local runner: wiring", () => {
  const pkg = JSON.parse(readFileSync(path.join(WEB, "package.json"), "utf8")) as { scripts: Record<string, string> };

  it("is the npm script eval:regression, a script in apps/web/scripts/", () => {
    expect(pkg.scripts["eval:regression"]).toMatch(/scripts\/taste-regression\.ts/);
    expect(existsSync(path.join(WEB, "scripts", "taste-regression.ts"))).toBe(true);
  });

  it("never runs in CI: not part of npm test and not named in any GitHub workflow", () => {
    expect(pkg.scripts.test).not.toMatch(/eval:regression|taste-regression/);
    const workflows = path.join(REPO, ".github", "workflows");
    for (const f of readdirSync(workflows)) {
      const text = readFileSync(path.join(workflows, f), "utf8");
      expect(text, f).not.toMatch(/eval:regression|taste-regression/);
    }
  });
});
