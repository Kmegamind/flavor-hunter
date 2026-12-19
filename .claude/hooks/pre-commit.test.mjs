// Tests the git pre-commit hook (.githooks/pre-commit) in a throwaway git repo.
// Run: node --test .claude/hooks/*.test.mjs
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const hook = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.githooks', 'pre-commit');

function repo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'fh-precommit-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  mkdirSync(path.join(dir, '.githooks'));
  copyFileSync(hook, path.join(dir, '.githooks', 'pre-commit'));
  chmodSync(path.join(dir, '.githooks', 'pre-commit'), 0o755);
  const run = () => spawnSync('sh', ['.githooks/pre-commit'], { cwd: dir, encoding: 'utf8' });
  return { dir, git, run };
}

test('passes with nothing staged and with English-only files', () => {
  const r = repo();
  assert.equal(r.run().status, 0);
  writeFileSync(path.join(r.dir, 'notes.md'), 'Plain English.\n');
  r.git('add', 'notes.md');
  const res = r.run();
  assert.equal(res.status, 0, res.stderr);
});

test('fails with file:line on staged CJK text', () => {
  const r = repo();
  writeFileSync(path.join(r.dir, 'notes.md'), 'line one\nhello \u4e2d\u6587\n');
  r.git('add', 'notes.md');
  const res = r.run();
  assert.equal(res.status, 1);
  assert.match(res.stderr, /notes\.md:2: CJK characters/);
});

test('checks staged content only: unstaged files and other extensions are ignored', () => {
  const r = repo();
  writeFileSync(path.join(r.dir, 'data.csv'), '\u4e2d\n');
  writeFileSync(path.join(r.dir, 'unstaged.md'), '\u4e2d\n');
  writeFileSync(path.join(r.dir, 'ok.md'), 'fine\n');
  r.git('add', 'data.csv', 'ok.md');
  const res = r.run();
  assert.equal(res.status, 0, res.stderr);
});
