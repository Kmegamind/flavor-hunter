/**
 * Issue #69, AC-06-01 (PRD rule 6.5): Eat this is the only way to log a meal and the only source of stamps. This
 * test scans the app source (tests excluded) and allows creating `meal_logs` rows only in the meal log store, and no
 * writes to `stamps` at all (it is a view over meal logs). Deleting meal logs (Start over, account deletion) is
 * allowed anywhere: it removes stamps, never creates one.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../..");
/** The one module that writes meal logs; only Eat this (./eat-this.ts) uses it. */
const MEAL_LOG_WRITER = "server/passport/meal-logs.ts";

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\.(ts|tsx)$/.test(e.name) ? [full] : [];
  });
}

/** Ways `source` could write a meal log or a stamp. */
function writeViolations(rel: string, source: string): string[] {
  const out: string[] = [];
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
  const q = "[\"'`]";
  const createsLog = new RegExp(
    `from\\(\\s*${q}meal_logs${q}\\s*\\)\\s*\\.(insert|upsert)\\s*\\(|\\binsert\\s+into\\s+(public\\.)?meal_logs\\b`,
    "i",
  );
  const writesStamp = new RegExp(
    `from\\(\\s*${q}stamps${q}\\s*\\)\\s*\\.(insert|upsert|update|delete)\\s*\\(|\\b(insert\\s+into|update|delete\\s+from)\\s+(public\\.)?stamps\\b`,
    "i",
  );
  if (createsLog.test(code) && rel !== MEAL_LOG_WRITER) out.push(`${rel}: creates meal_logs rows outside ${MEAL_LOG_WRITER}`);
  if (writesStamp.test(code)) out.push(`${rel}: writes stamps (a view over meal_logs)`);
  return out;
}

describe("Eat this is the only meal log writer (AC-06-01)", () => {
  it("no app source writes meal_logs outside the meal log store, and nothing writes stamps", () => {
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(50);
    const violations = files.flatMap((f) =>
      writeViolations(path.relative(SRC, f).split(path.sep).join("/"), readFileSync(f, "utf8")),
    );
    expect(violations).toEqual([]);
  });

  it("the meal log store is the module that inserts meal logs", () => {
    const store = readFileSync(path.join(SRC, MEAL_LOG_WRITER), "utf8");
    expect(store).toMatch(/from\("meal_logs"\)\s*\.insert\(/);
    expect(writeViolations(MEAL_LOG_WRITER, store)).toEqual([]);
  });

  it("catches each kind of write", () => {
    const bad: Record<string, string> = {
      insert: `client.from("meal_logs").insert({ dish_id })`,
      upsert: `client.from('meal_logs').upsert(row)`,
      sql: "db.query(`insert into public.meal_logs (user_id) values ($1)`)",
      stamp: `client.from("stamps").insert({ dish_id })`,
    };
    for (const [kind, code] of Object.entries(bad)) {
      expect(writeViolations("features/x.ts", code), kind).not.toEqual([]);
    }
    expect(writeViolations("features/x.ts", `client.from("meal_logs").select("id")`)).toEqual([]);
    expect(writeViolations("server/account/x.ts", `client.from("meal_logs").delete().eq("user_id", id)`)).toEqual([]);
  });
});
