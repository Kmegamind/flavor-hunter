#!/usr/bin/env node
// Client bundle secret scan (issue 151). No dependencies; Node 24.
//
// Why: server keys must never reach what the browser downloads. CI builds the app with fake canary keys
// (DEEPSEEK_API_KEY, SUPABASE_SECRET_KEY), then runs this over .next/static. It fails (exit 1) if any file
// holds a DeepSeek-style key (`sk-` + 32 or more key characters, which also covers `sk-ant-…`) or a Supabase
// secret key (`sb_secret_` + 16 or more). Patterns need key-length tails and a non-word character before
// `sk-`, so a bare prefix in code (a startsWith check) or a word like `task-…` is not a hit.
// It prints file names only, never the matched text.
//
// Usage: node scripts/scan_client_bundle.mjs <folder>   (CI: apps/web/.next/static)
// Tested in apps/web/src/ci/client-bundle-scan.test.ts.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const PATTERNS = [
  { name: 'DeepSeek-style API key (sk-...)', regex: /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{32,}/ },
  { name: 'Supabase secret key (sb_secret_...)', regex: /sb_secret_[A-Za-z0-9_-]{16,}/ },
];

const target = process.argv[2];
if (!target) {
  console.error('Usage: node scripts/scan_client_bundle.mjs <folder>');
  process.exit(1);
}
const root = path.resolve(target);
try {
  if (!statSync(root).isDirectory()) throw new Error('not a folder');
} catch {
  console.error(`::error::${root} is missing; did the build run?`);
  process.exit(1);
}

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile()) yield full;
  }
}

let scanned = 0;
const hits = [];
for (const file of walk(root)) {
  scanned += 1;
  const text = readFileSync(file, 'latin1');
  for (const p of PATTERNS) {
    if (p.regex.test(text)) hits.push(`${path.relative(root, file)}: ${p.name}`);
  }
}

if (hits.length > 0) {
  for (const h of hits) console.error(`::error::${h}`);
  console.error('A secret key pattern was found in the client bundle (files above). Keys belong in server-only code.');
  process.exit(1);
}
console.log(`No secret key patterns in ${scanned} file(s) under ${target}.`);
