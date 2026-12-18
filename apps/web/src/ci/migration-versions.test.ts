import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// Issue 151: parallel PRs once picked the same migration version (20261218120000) and nothing caught it.
// scripts/check_migration_versions.mjs fails when two files in a migrations folder share a version prefix,
// or when a prefix is not exactly 14 digits. CI runs it on supabase/migrations/; this test runs it too.
const script = path.resolve(__dirname, "../../../../scripts/check_migration_versions.mjs");
const realDir = path.resolve(__dirname, "../../../../supabase/migrations");

const dirs: string[] = [];
function folder(files: string[]): string {
  const dir = mkdtempSync(path.join(tmpdir(), "fh-migrations-"));
  dirs.push(dir);
  for (const f of files) writeFileSync(path.join(dir, f), "select 1;\n");
  return dir;
}
function check(dir: string) {
  const run = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("migration versions (issue 151)", () => {
  it("passes on the repo's supabase/migrations/", () => {
    const { status, output } = check(realDir);
    expect(status, output).toBe(0);
    expect(output).toMatch(/unique/);
  });

  it("passes on unique 14-digit versions", () => {
    const { status, output } = check(folder(["20261218120000_a.sql", "20261218120100_b.sql"]));
    expect(status, output).toBe(0);
  });

  it("fails when two files share a version, and names both", () => {
    const { status, output } = check(folder(["20261218120000_ai_calls.sql", "20261218120000_profiles_trigger.sql"]));
    expect(status).toBe(1);
    expect(output).toContain("20261218120000_ai_calls.sql");
    expect(output).toContain("20261218120000_profiles_trigger.sql");
  });

  it.each([
    ["13 digits", "2026121812000_a.sql"],
    ["15 digits", "202612181200000_a.sql"],
    ["no underscore after the version", "20261218120000.sql"],
    ["a letter in the version", "2026121812000x_a.sql"],
  ])("fails on a prefix with %s", (_label, file) => {
    const { status, output } = check(folder([file]));
    expect(status).toBe(1);
    expect(output).toContain(file);
  });

  it("ignores files that are not .sql", () => {
    const { status, output } = check(folder(["20261218120000_a.sql", "README.md"]));
    expect(status, output).toBe(0);
  });

  it("fails on a missing folder", () => {
    const { status } = check(path.join(tmpdir(), "fh-no-such-folder"));
    expect(status).toBe(1);
  });
});
