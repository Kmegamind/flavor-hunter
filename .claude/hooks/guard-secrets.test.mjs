// Run: node --test .claude/hooks/*.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decide } from './guard-secrets.mjs';

const onBranch = (b, files = null) => ({ branchOf: () => b, filesAhead: () => files });
const bash = (command, branch = 'feat/1-x', files = null) =>
  decide({ tool_name: 'Bash', tool_input: { command }, cwd: '/repo' }, onBranch(branch, files));
const decision = (out) => out?.hookSpecificOutput?.permissionDecision ?? 'none';

test('denies reading, sourcing or copying a .env file', () => {
  for (const c of [
    'cat .env',
    'cat apps/web/.env.local',
    'less .env.production',
    'head -5 ./.env.local',
    'tail .env',
    'grep KEY .env.local',
    "sed -n '1,5p' apps/web/.env.local",
    'set -a; source .env.local; set +a',
    '. .env',
    'cp .env.local /tmp/x',
    'cat "apps/web/.env.local" | wc -l',
    'printenv',
    'printenv DEEPSEEK_API_KEY',
    'env',
    'env | sort',
    'export -p',
    'echo $DATABASE_URL',
    'echo "${SUPABASE_SECRET_KEY}"',
  ]) {
    const out = bash(c);
    assert.equal(decision(out), 'deny', c);
    assert.match(out.hookSpecificOutput.permissionDecisionReason, /never print secrets/i);
  }
});

test('allows .env.example, scratch env files and ordinary commands', () => {
  for (const c of [
    'cat .env.example',
    'diff .env.example apps/web/.env.example',
    'npm run -s db:env > /private/tmp/scratch/stack.env',
    'set -a; . /private/tmp/scratch/stack.env; set +a; npm test',
    'node --env-file=.env.local scripts/x.mjs',
    'env FOO=1 npm test',
    'echo $HOME',
    'echo "${DATABASE_URL:+set}"',
    'ls apps/web',
    'npm run lint && npm test',
  ]) {
    assert.equal(decision(bash(c)), 'none', c);
  }
});

test('denies Read, Edit, Write and Grep of .env files but not .env.example', () => {
  const t = (tool_name, tool_input) => decision(decide({ tool_name, tool_input }));
  assert.equal(t('Read', { file_path: '/repo/apps/web/.env.local' }), 'deny');
  assert.equal(t('Edit', { file_path: '/repo/.env', old_string: 'a', new_string: 'b' }), 'deny');
  assert.equal(t('Write', { file_path: '/repo/.env.production', content: 'x' }), 'deny');
  assert.equal(t('Grep', { pattern: 'KEY', path: '/repo/apps/web/.env.local' }), 'deny');
  assert.equal(t('Grep', { pattern: 'KEY', glob: '.env*' }), 'deny');
  assert.equal(t('Read', { file_path: '/repo/.env.example' }), 'none');
  assert.equal(t('Write', { file_path: '/repo/.env.example', content: 'NAME=' }), 'none');
  assert.equal(t('Grep', { pattern: 'KEY', path: '/repo/apps/web/src' }), 'none');
  assert.equal(t('Read', { file_path: '/repo/docs/environment.md' }), 'none');
});

test('denies git push to main', () => {
  for (const c of [
    'git push origin main',
    'git push origin HEAD:main',
    'git push --force origin main',
    'git push -f origin +main',
    'git push origin feat/1-x:refs/heads/main',
    'git push origin :main',
    'git -C /repo push origin main',
    'git push --all origin',
    'cd /repo && git push -u origin main',
  ]) {
    const out = bash(c);
    assert.equal(decision(out), 'deny', c);
    assert.match(out.hookSpecificOutput.permissionDecisionReason, /open a pull request/);
  }
  assert.equal(decision(bash('git push', 'main')), 'deny', 'bare push while on main');
  assert.equal(decision(bash('git push origin HEAD', 'main')), 'deny', 'push HEAD while on main');
});

test('allows a plain push of main whose new commits change only Markdown docs (owner 2026-12-27)', () => {
  const docs = ['docs/decisions.md', 'docs/build-log.md', 'docs/known-issues.md', 'docs/process/merging.md', 'README.md'];
  for (const c of ['git push origin main', 'git push -u origin main', 'git push origin HEAD:main', 'git push', 'git push origin HEAD']) {
    assert.equal(decision(bash(c, 'main', docs)), 'none', c);
  }
});

test('allows a plain push of main whose new commits change only images under docs/ (owner 2026-12-27)', () => {
  const files = ['docs/design/app/today-recipe-back-front-light.png', 'docs/design/reference/x.jpg', 'docs/build-log.md'];
  assert.equal(decision(bash('git push origin main', 'main', files)), 'none');
});

test('still denies images outside docs/ or under docs/features/, and other binary or code files', () => {
  for (const f of ['apps/web/public/icon.png', 'docs/features/flow.png', 'docs/design/app/x.svg', 'docs/design/tokens.css', 'data/seed/x.png']) {
    assert.equal(decision(bash('git push origin main', 'main', [f])), 'deny', f);
  }
});

test('still denies a push of main that is not a plain docs-only fast-forward', () => {
  const docs = ['docs/decisions.md'];
  const cases = [
    ['git push origin main', 'main', ['docs/decisions.md', 'apps/web/src/a.ts'], 'code file'],
    ['git push origin main', 'main', ['docs/DESIGN.md'], 'DESIGN.md'],
    ['git push origin main', 'main', ['CLAUDE.md'], 'CLAUDE.md'],
    ['git push origin main', 'main', ['apps/web/CLAUDE.md'], 'nested CLAUDE.md'],
    ['git push origin main', 'main', ['AGENTS.md'], 'AGENTS.md'],
    ['git push origin main', 'main', ['docs/features/07-dietary-safety.md'], 'dietary ACs'],
    ['git push origin main', 'main', ['docs/decisions.md', 'docs/features/02-today.md'], 'feature ACs with a plain doc'],
    ['git push origin main', 'main', ['.claude/agents/implementer.md'], 'guardrail md'],
    ['git push origin main', 'main', ['.github/pull_request_template.md'], '.github md'],
    ['git push origin main', 'main', [], 'nothing ahead'],
    ['git push origin main', 'main', null, 'not a fast-forward'],
    ['git push -f origin main', 'main', docs, 'force'],
    ['git push --force-with-lease origin main', 'main', docs, 'force with lease'],
    ['git push origin +main', 'main', docs, 'plus refspec'],
    ['git push origin :main', 'main', docs, 'delete'],
    ['git push --all origin', 'main', docs, 'all'],
    ['git push origin feat/1-x:main', 'main', docs, 'other branch to main'],
    ['git push origin main', 'feat/1-x', docs, 'not on main'],
    ['git push upstream main', 'main', docs, 'other remote'],
    ['git push origin main && git push origin main:other', 'main', docs, 'two pushes'],
  ];
  for (const [c, b, f, why] of cases) assert.equal(decision(bash(c, b, f)), 'deny', why);
});

test('allows pushes of feature and wave branches', () => {
  for (const c of [
    'git push -u origin chore/hooks',
    'git push origin feat/12-main-dishes',
    'git push origin wave/sprint-5-1',
    'git push --force-with-lease origin fix/3-x',
    'git push origin HEAD',
    'git push',
    'git fetch origin main',
    'git log origin/main..HEAD',
  ]) {
    assert.equal(decision(bash(c, 'feat/1-x')), 'none', c);
  }
});

test('the script reads stdin and prints the JSON decision; silent when allowed', () => {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'guard-secrets.mjs');
  const run = (input) => execFileSync('node', [script], { input: JSON.stringify(input), encoding: 'utf8' });
  const out = JSON.parse(run({ tool_name: 'Bash', tool_input: { command: 'cat .env.local' } }));
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(run({ tool_name: 'Bash', tool_input: { command: 'ls' } }), '');
  assert.equal(execFileSync('node', [script], { input: 'not json', encoding: 'utf8' }), '');
});
