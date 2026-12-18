// `npm run test:catalog -- <export.json>`: runs the AC-07-22 safety test (all 8,192 dietary rule sets) on a
// catalog export written by `uv run --project pipeline flavor-pipeline export-catalog --out <export.json>`.
// CI's pipeline job runs it on every PR on the catalog the dbt marts publish (issue #39).
//
// This only checks the argument and starts Vitest on src/engine/eligibility/exhaustive.test.ts with
// FH_CATALOG_EXPORT set; the test itself lives there. Node runs this file directly (built-in type stripping).
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const arg = process.argv[2];
if (!arg) {
  console.error("usage: npm run test:catalog -- <catalog export JSON from `flavor-pipeline export-catalog`>");
  process.exit(2);
}
const exportFile = path.resolve(process.env.INIT_CWD ?? process.cwd(), arg);
if (!existsSync(exportFile)) {
  console.error(`test:catalog: export file not found: ${exportFile}`);
  process.exit(2);
}

const result = spawnSync(
  "npx",
  ["vitest", "run", "src/engine/eligibility/exhaustive.test.ts", "-t", "exported catalog", "--silent=false"],
  { stdio: "inherit", env: { ...process.env, FH_CATALOG_EXPORT: exportFile } },
);
process.exit(result.status ?? 1);
