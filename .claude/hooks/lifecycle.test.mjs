// Tests for the SubagentStop (subagent-cleanup) and SessionStart (session-start) hooks.
// Run: node --test .claude/hooks/*.test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { decide as cleanup } from './subagent-cleanup.mjs';
import { decide as sessionStart } from './session-start.mjs';

const tmp = () => mkdtempSync(path.join(tmpdir(), 'fh-hooks-'));

test('subagent-cleanup warns when the stack lock exists', async () => {
  const lock = path.join(tmp(), 'stack.lock');
  mkdirSync(lock);
  const out = await cleanup({}, { env: { FH_STACK_LOCK: lock }, isRunning: async () => false });
  assert.equal(out.hookSpecificOutput.hookEventName, 'SubagentStop');
  assert.match(out.hookSpecificOutput.additionalContext, /npm run db:stop/);
  assert.match(out.hookSpecificOutput.additionalContext, /rmdir/);
  assert.equal(out.decision, undefined, 'never blocks');
});

test('subagent-cleanup warns when a stack runs without a lock', async () => {
  const out = await cleanup({}, { env: {}, isRunning: async () => true });
  assert.match(out.hookSpecificOutput.additionalContext, /running but no stack lock/);
  const lockGone = await cleanup({}, { env: { FH_STACK_LOCK: '/nonexistent/lock' }, isRunning: async () => true });
  assert.match(lockGone.hookSpecificOutput.additionalContext, /rmdir \/nonexistent\/lock/);
});

test('subagent-cleanup is silent when all is clean, and on the second stop', async () => {
  assert.equal(await cleanup({}, { env: {}, isRunning: async () => false }), null);
  assert.equal(await cleanup({ stop_hook_active: true }, { env: {}, isRunning: async () => true }), null);
});

test('session-start points at the newest handoff, path only', () => {
  const parent = tmp();
  const repo = path.join(parent, 'flavor-hunter');
  mkdirSync(repo);
  for (const d of ['handoff-2026-12-18', 'handoff-2026-12-19']) {
    mkdirSync(path.join(parent, d));
    writeFileSync(path.join(parent, d, 'HANDOFF.md'), 'SECRET-LOOKING CONTENT');
  }
  mkdirSync(path.join(parent, 'handoff-2026-12-20')); // no HANDOFF.md: skipped
  const out = sessionStart({}, { env: { CLAUDE_PROJECT_DIR: repo }, rootOf: (d) => d });
  const ctx = out.hookSpecificOutput.additionalContext;
  assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.ok(ctx.includes(path.join(parent, 'handoff-2026-12-19', 'HANDOFF.md')));
  assert.match(ctx, /read it first/);
  assert.ok(!ctx.includes('SECRET-LOOKING'), 'never prints file contents');
});

test('session-start says nothing without a handoff', () => {
  const repo = path.join(tmp(), 'flavor-hunter');
  mkdirSync(repo);
  assert.equal(sessionStart({}, { env: { CLAUDE_PROJECT_DIR: repo }, rootOf: (d) => d }), null);
});
