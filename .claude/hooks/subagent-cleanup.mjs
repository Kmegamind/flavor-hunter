#!/usr/bin/env node
// SubagentStop hook: warns when a subagent may leave the local Supabase stack running or its lock behind.
//   - If env FH_STACK_LOCK names a lock directory and it exists, or
//   - `supabase status` (from apps/web) reports a running stack while no lock exists,
// it adds a warning to the subagent's context (hookSpecificOutput.additionalContext) and a one-line notice for the
// user (systemMessage). Per the hooks docs, additionalContext lets the subagent take one more turn to clean up;
// on that second stop (`stop_hook_active` is true) the hook stays silent, so it never loops and never blocks.
// Fast and fail-safe: `supabase status` gets 7 s; any error means "say nothing". Docs: docs/process/hooks.md.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { isMain, runHook } from './lib.mjs';

/** Resolves true when `supabase status` exits 0 (a stack is running), false otherwise or on timeout. */
export function stackRunning(projectDir) {
  const web = path.join(projectDir, 'apps', 'web');
  const bin = path.join(web, 'node_modules', '.bin', 'supabase');
  if (!existsSync(bin)) return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile(bin, ['status', '--workdir', '../..'], { cwd: web, timeout: 7000 }, (err) => resolve(!err));
  });
}

export async function decide(input, { env = process.env, isRunning = stackRunning } = {}) {
  if (input?.stop_hook_active) return null;
  const projectDir = env.CLAUDE_PROJECT_DIR || input?.cwd || process.cwd();
  const lock = env.FH_STACK_LOCK || '';
  const lockHeld = Boolean(lock) && existsSync(lock);
  let problem = '';
  if (lockHeld) {
    problem = `the local Supabase stack lock ${lock} still exists`;
  } else if (await isRunning(projectDir)) {
    problem = 'the local Supabase stack is running but no stack lock is held';
  }
  if (!problem) return null;
  const fix =
    'If you started the stack or took the lock, run `npm run db:stop` in apps/web' +
    (lock ? ` and then \`rmdir ${lock}\`` : ' and remove the stack lock directory') +
    ' before you finish. If another agent holds it, leave it alone and say so in your report.';
  return {
    systemMessage: `subagent-cleanup: ${problem}.`,
    hookSpecificOutput: {
      hookEventName: 'SubagentStop',
      additionalContext: `Warning (subagent-cleanup hook): ${problem}. ${fix}`,
    },
  };
}

if (isMain(import.meta.url)) runHook((input) => decide(input));
