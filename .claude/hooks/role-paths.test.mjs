// Run: node --test .claude/hooks/*.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decide, ROLES, violations } from './role-paths.mjs';

const ROOT = '/repo';
const fakeRoot = (file) => (file.startsWith(ROOT + '/') ? ROOT : null);
const edit = (role, rel, tool = 'Edit') =>
  decide({ tool_name: tool, tool_input: { file_path: `${ROOT}/${rel}` }, cwd: ROOT }, role, { rootOf: fakeRoot });
const decision = (out) => out?.hookSpecificOutput?.permissionDecision ?? 'allow';

const CASES = {
  'spec-writer': {
    allow: ['docs/features/03-swipe.md', 'docs/DESIGN.md', '.agent-handoff/226/spec.md'],
    deny: ['apps/web/src/app/page.tsx', 'CLAUDE.md', '.claude/agents/implementer.md'],
  },
  'test-writer': {
    allow: [
      'apps/web/src/features/swipe/swipe.test.tsx',
      'apps/web/e2e/swipe.spec.ts',
      'apps/web/tests/db/helpers.ts',
      'pipeline/tests/test_origins.py',
      'analysis/annotation_v2/tests/test_x.py',
      '.agent-handoff/226/tests.md',
    ],
    deny: [
      'apps/web/src/features/swipe/swipe-stack.tsx',
      'supabase/migrations/1_x.sql',
      '.claude/hooks/x.test.mjs',
      'scripts/live/live_guard.py',
      'scripts/live/tests/test_live_guard.py',
    ],
  },
  implementer: {
    allow: [
      'apps/web/src/features/swipe/swipe-stack.tsx',
      'supabase/migrations/1_x.sql',
      'docs/DESIGN.md',
      'scripts/check_migration_versions.mjs',
    ],
    deny: [
      'apps/web/src/features/swipe/swipe.test.tsx',
      'apps/web/e2e/swipe.spec.ts',
      'pipeline/tests/test_origins.py',
      '.claude/settings.json',
      '.githooks/pre-commit',
      'CLAUDE.md',
      'scripts/live/live_run.py',
      'scripts/live/live_guard.py',
    ],
  },
  reviewer: {
    allow: ['.agent-handoff/226/review-safety.md'],
    deny: ['apps/web/src/engine/eligibility/index.ts', 'docs/known-issues.md'],
  },
  'data-scientist': {
    allow: ['analysis/model_eval/evaluate.py', 'docs/research/2026-12-22-x.md'],
    deny: ['apps/web/src/engine/score.ts', 'docs/decisions.md'],
  },
  'release-watcher': { allow: ['.agent-handoff/226/release.md'], deny: ['apps/web/package.json'] },
  scribe: {
    allow: ['docs/build-log.md', 'docs/decisions.md', 'docs/known-issues.md', 'docs/process/agent-runs.md'],
    deny: ['docs/PRD.md', 'apps/web/src/app/page.tsx'],
  },
};

test('every role has cases and every case gets the expected decision', () => {
  assert.deepEqual(Object.keys(CASES).sort(), Object.keys(ROLES).sort());
  for (const [role, { allow, deny }] of Object.entries(CASES)) {
    for (const rel of allow) assert.equal(decision(edit(role, rel)), 'allow', `${role} ${rel}`);
    for (const rel of deny) {
      const out = edit(role, rel);
      assert.equal(decision(out), 'deny', `${role} ${rel}`);
      assert.match(out.hookSpecificOutput.permissionDecisionReason, new RegExp(`Role ${role}`));
    }
  }
});

test('Write and NotebookEdit are judged like Edit; other tools are not judged', () => {
  assert.equal(decision(edit('reviewer', 'apps/web/src/x.ts', 'Write')), 'deny');
  const nb = decide({ tool_name: 'NotebookEdit', tool_input: { notebook_path: `${ROOT}/x.ipynb` } }, 'reviewer', {
    rootOf: fakeRoot,
  });
  assert.equal(decision(nb), 'deny');
  assert.equal(edit('reviewer', 'apps/web/src/x.ts', 'Read'), null);
  assert.equal(edit('reviewer', 'apps/web/src/x.ts', 'Bash'), null);
});

test('a file outside any git checkout is denied; an unknown or missing role does nothing', () => {
  const out = decide({ tool_name: 'Write', tool_input: { file_path: '/elsewhere/x.md' } }, 'scribe', {
    rootOf: fakeRoot,
  });
  assert.equal(decision(out), 'deny');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /outside a git checkout/);
  assert.equal(edit(undefined, 'apps/web/src/x.ts'), null);
  assert.equal(edit('coordinator', 'apps/web/src/x.ts'), null);
});

test('a reviewer may write a scratch file in the temp folder, outside every git checkout (owner 2026-12-24)', () => {
  const opts = { rootOf: fakeRoot, tempRoots: ['/tmp'] };
  const write = (role, file) => decide({ tool_name: 'Write', tool_input: { file_path: file } }, role, opts);
  assert.equal(decision(write('reviewer', '/tmp/claude-1/scratchpad/fuzz/fuzz.test.ts')), 'allow');
  // Only reviewers, only the temp folder, and never a git checkout that sits inside it.
  assert.equal(decision(write('scribe', '/tmp/claude-1/scratchpad/notes.md')), 'deny');
  assert.equal(decision(write('reviewer', '/elsewhere/x.md')), 'deny');
  assert.equal(decision(write('reviewer', '/tmpfoo/x.md')), 'deny');
  const inWorktree = decide(
    { tool_name: 'Write', tool_input: { file_path: '/tmp/wt/apps/web/src/x.ts' } },
    'reviewer',
    { rootOf: (f) => (f.startsWith('/tmp/wt/') ? '/tmp/wt' : null), tempRoots: ['/tmp'] },
  );
  assert.equal(decision(inWorktree), 'deny');
});

test('no role may edit the live database helpers in scripts/live/ (#353)', () => {
  const files = ['scripts/live/live_guard.py', 'scripts/live/live_ro_q.py', 'scripts/live/tests/test_live_guard.py'];
  for (const role of Object.keys(ROLES)) {
    for (const rel of files) {
      for (const tool of ['Edit', 'Write', 'NotebookEdit']) {
        assert.equal(decision(edit(role, rel, tool)), 'deny', `${role} ${tool} ${rel}`);
      }
    }
    assert.deepEqual(violations(role, files), files, role);
  }
  // A sibling folder is not caught by the scripts/live/ rule.
  assert.equal(decision(edit('implementer', 'scripts/livex/x.py')), 'allow');
});

test('violations lists the changed paths a role may not edit', () => {
  const files = ['apps/web/src/x.ts', 'apps/web/src/x.test.ts', 'docs/build-log.md'];
  assert.deepEqual(violations('implementer', files), ['apps/web/src/x.test.ts']);
  assert.deepEqual(violations('test-writer', files), ['apps/web/src/x.ts', 'docs/build-log.md']);
  assert.deepEqual(violations('scribe', files), ['apps/web/src/x.ts', 'apps/web/src/x.test.ts']);
  assert.deepEqual(violations('nobody', files), files);
});

test('--check mode reports the role and exits 0 when the range is clean', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const out = execFileSync('node', [path.join(here, 'role-paths.mjs'), '--check', 'implementer', 'HEAD..HEAD'], {
    cwd: here,
  }).toString();
  assert.match(out, /0 changed file\(s\), 0 outside the implementer role/);
});

test('relative paths resolve against cwd', () => {
  const out = decide({ tool_name: 'Edit', tool_input: { file_path: 'apps/web/src/x.ts' }, cwd: ROOT }, 'reviewer', {
    rootOf: fakeRoot,
  });
  assert.equal(decision(out), 'deny');
});

test('runs as a script: denies with JSON on stdout, says nothing when allowed, exits 0', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const repo = path.resolve(here, '..', '..');
  const input = JSON.stringify({
    tool_name: 'Edit',
    tool_input: { file_path: path.join(repo, 'apps/web/package.json') },
    cwd: repo,
  });
  const out = execFileSync('node', [path.join(here, 'role-paths.mjs'), 'reviewer'], { input }).toString();
  assert.equal(JSON.parse(out).hookSpecificOutput.permissionDecision, 'deny');
  const none = execFileSync('node', [path.join(here, 'role-paths.mjs'), 'implementer'], { input }).toString();
  assert.equal(none, '');
});
