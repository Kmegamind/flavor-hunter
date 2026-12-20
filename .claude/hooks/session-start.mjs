#!/usr/bin/env node
// SessionStart hook: points the model at the newest coordinator handoff note, `../handoff-*/HANDOFF.md` next to
// the repo (the main checkout, also when the session runs in a worktree). Prints only the path, never file
// contents; prints nothing when there is no handoff. Docs: docs/process/hooks.md.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { isMain, runHook } from './lib.mjs';

/** The main checkout's root: the parent of git's common dir (worktrees share it), else the project dir. */
export function repoRoot(projectDir) {
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: projectDir,
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (common) return path.dirname(common);
  } catch {
    // not a git checkout: fall back below
  }
  return projectDir;
}

/** Newest `handoff-*` folder (by name; names carry an ISO date) next to `root` that has a HANDOFF.md. */
export function newestHandoff(root) {
  const parent = path.dirname(root);
  let names;
  try {
    names = readdirSync(parent).filter((n) => n.startsWith('handoff-')).sort().reverse();
  } catch {
    return null;
  }
  for (const n of names) {
    const file = path.join(parent, n, 'HANDOFF.md');
    if (existsSync(file)) return file;
  }
  return null;
}

export function decide(input, { env = process.env, rootOf = repoRoot } = {}) {
  const projectDir = env.CLAUDE_PROJECT_DIR || input?.cwd || process.cwd();
  const file = newestHandoff(rootOf(projectDir));
  if (!file) return null;
  return {
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: `A coordinator handoff note exists: ${file} - read it first.`,
    },
  };
}

if (isMain(import.meta.url)) runHook((input) => decide(input));
