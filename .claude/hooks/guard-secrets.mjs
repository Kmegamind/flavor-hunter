#!/usr/bin/env node
// PreToolUse hook (Bash, Read, Grep, Edit, Write): denies
//   1. any touch of a `.env*` file other than `.env.example` (reading, sourcing, copying, editing it),
//      and commands that dump environment variables (`printenv`, bare `env`, `echo $SECRET_NAME`);
//   2. `git push` whose target is `main` (explicit refspec, `--all`/`--mirror`, or a bare push while on main).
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
  'wave/) and open a pull request; only the owner merges into main.';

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

export function decide(input, { branchOf = currentBranch } = {}) {
  const tool = input?.tool_name;
  const ti = input?.tool_input ?? {};
  if (tool === 'Bash') {
    const command = String(ti.command ?? '');
    if (bashTouchesSecrets(command)) return preToolUse('deny', ENV_REASON);
    if (pushesToMain(command, input.cwd, branchOf)) return preToolUse('deny', PUSH_REASON);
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
