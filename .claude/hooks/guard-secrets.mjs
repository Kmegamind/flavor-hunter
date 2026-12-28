#!/usr/bin/env node
// PreToolUse hook (Bash, Read, Grep, Edit, Write): denies
//   1. any touch of a `.env*` file other than `.env.example` (reading, sourcing, copying, editing it),
//      and commands that dump environment variables (`printenv`, bare `env`, `echo $SECRET_NAME`);
//   2. `git push` whose target is `main` (explicit refspec, `--all`/`--mirror`, or a bare push while on main),
//      except a plain fast-forward push of the checked-out `main` whose new commits change only Markdown docs or images under docs/
//      (owner, 2026-12-27; see docsOnlyMainPush).
// The deny reason tells the model what to do instead. It never prints a secret value.
// Docs: docs/process/hooks.md. Tests: guard-secrets.test.mjs.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { isMain, preToolUse, runHook, segments, words } from './lib.mjs';

const ENV_REASON =
  'Blocked by the guard-secrets hook: this touches a .env file or dumps environment variables, which can print ' +
  'secrets. Never print secrets. Use the scrubbed helper scripts instead (e.g. `npm run -s db:env > <scratch file>` ' +
  'for the local stack, or check whether a variable is set with `[ -n "$NAME" ] && echo set`). Only .env.example ' +
  '(names only) may be read or edited.';
const PUSH_REASON =
  'Blocked by the guard-secrets hook: pushing to main is not allowed. Push a branch (feat/, fix/, docs/, chore/, ' +
  'wave/) and open a pull request; only the owner merges into main. Exception: a plain `git push origin main` from ' +
  'the main checkout whose new commits change only plain Markdown docs (not CLAUDE.md, AGENTS.md, docs/features/, ' +
  'docs/DESIGN.md, .claude/ or .github/) or images under docs/.';

// A `.env` file name: starts a word or follows a slash, quote, `=`, `<`, `>` or `:`.
const ENV_FILE = /(?:^|[\s/'"=<>:(])(\.env[A-Za-z0-9_.-]*)/g;
// Names whose value is secret or holds a password.
const SECRET_NAME = /(KEY|SECRET|TOKEN|PASSWORD|PASSWD|DATABASE_URL|DB_URL|SERVICE_ROLE)/i;

/** The `.env*` file names (not `.env.example`) mentioned in text. */
export function envFilesIn(text) {
  const found = [];
  for (const m of String(text ?? '').matchAll(ENV_FILE)) {
    const name = m[1].replace(/[.]+$/, '');
    if (name !== '.env.example') found.push(name);
  }
  return found;
}

function isEnvPath(p) {
  if (!p) return false;
  const base = path.basename(String(p));
  return base.startsWith('.env') && base !== '.env.example';
}

/** True when a Bash command touches a secret .env file or dumps environment variables. */
export function bashTouchesSecrets(command) {
  for (const seg of segments(command)) {
    // `node --env-file=.env.local` loads values without printing them; allow only that form.
    const withoutEnvFileFlag = seg.replace(/--env-file(?:-if-exists)?[=\s]+\S+/g, '');
    if (envFilesIn(withoutEnvFileFlag).length) return true;
    const w = words(seg);
    let i = 0;
    while (i < w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[i])) i++; // skip VAR=value prefixes
    const cmd = w[i];
    if (cmd === 'printenv') return true;
    if (cmd === 'env' && w.length === i + 1) return true;
    if ((cmd === 'export' || cmd === 'declare') && (w.length === i + 1 || w[i + 1] === '-p' || w[i + 1] === '-x')) return true;
    if (cmd === 'echo' || cmd === 'printf') {
      for (const m of seg.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)(\}|(?![A-Za-z0-9_:]))/g)) {
        if (SECRET_NAME.test(m[1])) return true;
      }
    }
  }
  return false;
}

const PUSH_VALUE_OPTS = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);

function currentBranch(cwd) {
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: cwd || process.cwd(),
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

/** True when a refspec's destination is main (`main`, `+main`, `HEAD:main`, `x:refs/heads/main`, `:main`). */
function targetsMain(refspec) {
  const spec = refspec.replace(/^\+/, '');
  const dst = spec.includes(':') ? spec.slice(spec.lastIndexOf(':') + 1) : spec;
  return dst === 'main' || dst === 'refs/heads/main';
}

/** True when a Bash command pushes to main. `branchOf(cwd)` is injectable for tests. */
export function pushesToMain(command, cwd, branchOf = currentBranch) {
  for (const seg of segments(command)) {
    const w = words(seg);
    let i = 0;
    while (i < w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[i])) i++;
    if (w[i] !== 'git') continue;
    i++;
    let dir = cwd;
    // git global options before the subcommand (-C <dir>, -c <k=v>, --no-pager ...)
    while (i < w.length && w[i].startsWith('-')) {
      if (w[i] === '-C') dir = path.resolve(cwd || '.', w[++i] ?? '.');
      else if (w[i] === '-c') i++;
      i++;
    }
    if (w[i] !== 'push') continue;
    const positional = [];
    for (let j = i + 1; j < w.length; j++) {
      const a = w[j];
      if (a === '--all' || a === '--mirror') return true;
      if (PUSH_VALUE_OPTS.has(a)) {
        j++;
        continue;
      }
      if (a.startsWith('-')) continue;
      positional.push(a);
    }
    const refspecs = positional.slice(1); // the first positional is the remote
    if (refspecs.some(targetsMain)) return true;
    const implicit = refspecs.length === 0 || refspecs.some((r) => r.replace(/^\+/, '') === 'HEAD');
    if (implicit && branchOf(dir) === 'main') return true;
  }
  return false;
}

/**
 * Files changed by the commits a push from `cwd` would add to origin/main, or null when that cannot be shown
 * (no origin/main, or HEAD is not a fast-forward of it). Injectable for tests.
 */
function filesAheadOfMain(cwd) {
  const git = (args) =>
    execFileSync('git', args, { cwd: cwd || process.cwd(), encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    git(['merge-base', '--is-ancestor', 'origin/main', 'HEAD']);
    return git(['diff', '--name-only', 'origin/main..HEAD']).split('\n').filter(Boolean);
  } catch {
    return null;
  }
}

/**
 * A Markdown doc that may reach main without a PR (owner, 2026-12-27): not a rule doc. Rule docs still need a PR:
 * CLAUDE.md and AGENTS.md (the coordinator checks them), docs/features/ (the ACs are the spec, dietary ones included),
 * docs/DESIGN.md (CI treats it as code) and anything under .claude/ or .github/ (guardrails).
 */
export function isPlainDoc(file) {
  // Images under docs/ (screenshots, references, frame strips) may also go straight to main (owner, 2026-12-27).
  if (file.startsWith('docs/') && !file.startsWith('docs/features/') && /\.(png|jpe?g|gif|webp)$/i.test(file)) return true;
  return (
    /\.md$/i.test(file) &&
    file !== 'docs/DESIGN.md' &&
    !/(^|\/)(CLAUDE|AGENTS)\.md$/.test(file) &&
    !file.startsWith('docs/features/') &&
    !file.startsWith('.claude/') &&
    !file.startsWith('.github/')
  );
}

/**
 * True for `git push [-u] origin main` (or `HEAD:main`, or a bare `git push` / `git push origin HEAD`) run while
 * the checkout is on main, with no force, delete, --all or --mirror, when every file the new commits change is a
 * plain Markdown doc (owner, 2026-12-27). Code still goes through a pull request.
 */
export function docsOnlyMainPush(command, cwd, branchOf = currentBranch, filesAhead = filesAheadOfMain) {
  const segs = segments(command).filter((seg) => /\bgit\b/.test(seg) && /\bpush\b/.test(seg));
  if (segs.length !== 1) return false;
  const w = words(segs[0]);
  let i = 0;
  while (i < w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[i])) i++;
  if (w[i] !== 'git' || w[i + 1] !== 'push') return false;
  const positional = [];
  for (const a of w.slice(i + 2)) {
    if (a === '-u' || a === '--set-upstream' || a === '-q' || a === '--quiet') continue;
    if (a.startsWith('-')) return false; // force, delete, --all, --mirror, options with values
    positional.push(a);
  }
  if (positional.length > 2 || (positional.length >= 1 && positional[0] !== 'origin')) return false;
  const ref = positional[1];
  if (ref !== undefined && !['main', 'HEAD:main', 'HEAD', 'refs/heads/main', 'HEAD:refs/heads/main'].includes(ref)) return false;
  if (branchOf(cwd) !== 'main') return false;
  const files = filesAhead(cwd);
  return Array.isArray(files) && files.length > 0 && files.every(isPlainDoc);
}

export function decide(input, { branchOf = currentBranch, filesAhead = filesAheadOfMain } = {}) {
  const tool = input?.tool_name;
  const ti = input?.tool_input ?? {};
  if (tool === 'Bash') {
    const command = String(ti.command ?? '');
    if (bashTouchesSecrets(command)) return preToolUse('deny', ENV_REASON);
    if (pushesToMain(command, input.cwd, branchOf) && !docsOnlyMainPush(command, input.cwd, branchOf, filesAhead)) {
      return preToolUse('deny', PUSH_REASON);
    }
    return null;
  }
  if (tool === 'Read' || tool === 'Edit' || tool === 'Write' || tool === 'NotebookEdit') {
    if (isEnvPath(ti.file_path ?? ti.notebook_path)) return preToolUse('deny', ENV_REASON);
    return null;
  }
  if (tool === 'Grep') {
    if (isEnvPath(ti.path) || envFilesIn(ti.glob).length) return preToolUse('deny', ENV_REASON);
    return null;
  }
  return null;
}

if (isMain(import.meta.url)) runHook((input) => decide(input));
