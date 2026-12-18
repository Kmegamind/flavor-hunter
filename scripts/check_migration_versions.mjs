#!/usr/bin/env node
// Migration version check (issue 151). No dependencies; Node 24.
//
// Why: Supabase and `flavor-pipeline migrate` key each migration by the 14-digit timestamp before the first
// underscore (`YYYYMMDDHHMMSS_name.sql`). Two parallel PRs once picked the same version and nothing caught it.
// This fails (exit 1) when two .sql files share a version, or when a file name does not start with exactly
// 14 digits and an underscore. Other files (e.g. a README) are ignored.
//
// Usage: node scripts/check_migration_versions.mjs [folder]   (default: supabase/migrations next to this script)
// Runs in CI (web job) and in `npm test` (apps/web/src/ci/migration-versions.test.ts).

import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(process.argv[2] ?? path.join(here, '..', 'supabase', 'migrations'));

let files;
try {
  files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
} catch (err) {
  console.error(`Cannot read migrations folder ${dir}: ${err.message}`);
  process.exit(1);
}

const problems = [];
const byVersion = new Map();
for (const file of files) {
  const m = /^(\d{14})_/.exec(file);
  if (!m) {
    problems.push(`${file}: name must start with a 14-digit version and an underscore (YYYYMMDDHHMMSS_name.sql)`);
    continue;
  }
  byVersion.set(m[1], [...(byVersion.get(m[1]) ?? []), file]);
}
for (const [version, names] of byVersion) {
  if (names.length > 1) problems.push(`version ${version} is used by ${names.length} files: ${names.join(', ')}`);
}

if (problems.length > 0) {
  for (const p of problems) console.error(`::error::${p}`);
  console.error(`${problems.length} problem(s) in ${dir}. Give each migration its own new version.`);
  process.exit(1);
}
console.log(`${files.length} migration file(s), all versions unique and 14 digits.`);
