#!/usr/bin/env node
// PreToolUse hook for role agents (.claude/agents/*.md): each role may only edit the files its role owns.
// Attached in an agent's frontmatter as: node "$CLAUDE_PROJECT_DIR/.claude/hooks/role-paths.mjs" <role>
// Covers Edit, Write and NotebookEdit. Shell writes are not covered; reviewers check the diff (docs/process/agents.md).
// Paths are judged relative to the git checkout that holds the file (a worktree or the main checkout).

import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMain, preToolUse, runHook } from './lib.mjs';

const HANDOFF = /^\.agent-handoff\//;
const TEST_FILE = [
  /\.test\.(ts|tsx|mts|mjs|js)$/,
  /^apps\/web\/e2e\//,
  /^apps\/web\/tests\//,
  /^pipeline\/tests\//,
  /^pipeline\/dbt\/tests\//,
  /(^|\/)tests?\/.*\.py$/,
  /(^|\/)test_[^/]*\.py$/,
];
// scripts/live/: the live database helpers run without a prompt, so a change needs a PR and review (#353).
const GUARDRAILS = [/^\.claude\//, /^\.githooks\//, /^CLAUDE\.md$/, /(^|\/)\.env/, /^scripts\/live\//];

/** What each role may edit: `allow` patterns (any match), then `deny` patterns (any match wins). */
export const ROLES = {
  'spec-writer': { allow: [/^docs\//, HANDOFF], deny: [] },
  'test-writer': { allow: [...TEST_FILE, HANDOFF], deny: GUARDRAILS },
  implementer: { allow: [/.*/], deny: [...TEST_FILE, ...GUARDRAILS] },
  reviewer: { allow: [HANDOFF], deny: [] },
  'data-scientist': { allow: [/^analysis\//, /^docs\/research\//, HANDOFF], deny: [] },
  'release-watcher': { allow: [HANDOFF], deny: [] },
  scribe: {
    allow: [
      /^docs\/build-log\.md$/,
      /^docs\/decisions\.md$/,
      /^docs\/known-issues\.md$/,
      /^docs\/process\/agent-runs\.md$/,
      HANDOFF,
    ],
    deny: [],
  },
};

const WHY = {
  'spec-writer': 'The spec writer edits docs only.',
  'test-writer': 'The test writer edits test files only; production code belongs to the implementer.',
  implementer:
    'The implementer does not edit tests or guardrails. If a test looks wrong, write a test change request in ' +
    '.agent-handoff/<issue>/impl.md for the test writer instead.',
  reviewer:
    'Reviewers are read-only; write findings to .agent-handoff/<issue>/review-<kind>.md (scratch files may go in the temp folder, outside every git checkout).',
  'data-scientist': 'The data scientist edits analysis/ and docs/research/ only.',
  'release-watcher': 'The release watcher does not edit files; it reports in .agent-handoff/<issue>/release.md.',
  scribe: 'The scribe edits the build log, decisions, known issues and agent-runs only.',
};

/** Nearest ancestor of `file` that holds a `.git` entry (directory or worktree file), or null. */
export function gitRootOf(file) {
  let dir = path.dirname(file);
  for (;;) {
    if (existsSync(path.join(dir, '.git'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** Temp folders where a reviewer may write scratch files (probes, fuzz tests); never inside a git checkout. */
const TEMP_ROOTS = [...new Set([os.tmpdir(), '/tmp', '/private/tmp'].map((d) => path.resolve(d)))];
const SCRATCH_ROLES = new Set(['reviewer']);

const isUnder = (file, dir) => file.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

export function decide(input, role, { rootOf = gitRootOf, tempRoots = TEMP_ROOTS } = {}) {
  const rules = ROLES[role];
  if (!rules) return null; // no or unknown role: this hook does not apply
  if (!['Edit', 'Write', 'NotebookEdit'].includes(input?.tool_name)) return null;
  const raw = input?.tool_input?.file_path ?? input?.tool_input?.notebook_path;
  if (!raw) return null;
  const file = path.resolve(input?.cwd || process.cwd(), raw);
  const root = rootOf(file);
  const rel = root ? path.relative(root, file).split(path.sep).join('/') : null;
  if (rel === null || rel.startsWith('..')) {
    // Owner 2026-12-24: reviewers may write throwaway files in the temp folder, outside every git checkout.
    if (SCRATCH_ROLES.has(role) && tempRoots.some((d) => isUnder(file, d))) return null;
    return preToolUse('deny', `Role ${role}: ${file} is outside a git checkout. ${WHY[role]}`);
  }
  const allowed = rules.allow.some((re) => re.test(rel)) && !rules.deny.some((re) => re.test(rel));
  return allowed ? null : preToolUse('deny', `Role ${role} may not edit ${rel}. ${WHY[role]}`);
}

/** Repo-relative paths in `files` that `role` may not edit (an unknown role gives every path). */
export function violations(role, files) {
  const rules = ROLES[role];
  if (!rules) return [...files];
  return files.filter((rel) => !(rules.allow.some((re) => re.test(rel)) && !rules.deny.some((re) => re.test(rel))));
}

// Two ways to run:
//   hook:  node role-paths.mjs <role>                    (stdin: PreToolUse JSON)
//   check: node role-paths.mjs --check <role> <git-range> (lists changed paths the role may not edit; exit 1 if any)
// The check also catches files written through the shell, which the hook cannot see.
if (isMain(import.meta.url)) {
  if (process.argv[2] === '--check') {
    const [, , , role, range] = process.argv;
    const { execFileSync } = await import('node:child_process');
    const files = execFileSync('git', ['diff', '--name-only', range], { encoding: 'utf8' }).split('\n').filter(Boolean);
    const bad = violations(role, files);
    for (const f of bad) process.stdout.write(`${role} may not edit: ${f}\n`);
    process.stdout.write(`${files.length} changed file(s), ${bad.length} outside the ${role} role\n`);
    process.exit(bad.length ? 1 : 0);
  }
  runHook((input) => decide(input, process.argv[2]));
}
