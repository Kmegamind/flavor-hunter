#!/usr/bin/env node
// PreToolUse hook (Bash): returns permissionDecision "ask" (the human confirms) when a command could change the
// live database:
//   - `flavor-pipeline migrate|load|publish|all|dbt` (also `python -m flavor_pipeline[.cli] ...`), unless the
//     command clearly targets a local or test database (localhost, 127.0.0.1, FH_TEST_DATABASE_URL, fh_test_);
//   - a script whose name starts with `live_`, except the read-only `live_ro.py`;
//   - `supabase db push` and `supabase link`;
//   - `psql` with a non-local host (or a connection string taken from a variable, whose host is unknown).
// Everything else gets no output (the normal permission flow runs). Docs: docs/process/hooks.md.

import { isMain, preToolUse, runHook, segments, words } from './lib.mjs';

const LOCAL_MARKER = /localhost|127\.0\.0\.1|FH_TEST_DATABASE_URL|fh_test_/;
const PIPELINE_WRITE =
  /(?:\bflavor-pipeline|-m\s+flavor_pipeline(?:\.cli)?)\s+(?:--?\S+\s+)*(migrate|load|publish|all|dbt)\b/;
const LIVE_SCRIPT = /(?:^|[\s/'"])(live_[A-Za-z0-9_-]*\.(?:py|sh|mjs|js|ts))\b/g;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '']);

const why = (what) =>
  `The ask-live-db hook flagged this command: ${what} could change the live database. ` +
  'The owner must confirm every live database change (CLAUDE.md). Approve only if this is intended.';

/** Hosts named in a psql segment; `null` entries mean "taken from a variable" (unknown). */
function psqlHosts(seg) {
  const hosts = [];
  const w = words(seg);
  for (let i = 0; i < w.length; i++) {
    const a = w[i];
    if (a === '-h' || a === '--host') hosts.push(w[i + 1] ?? '');
    else if (a.startsWith('--host=')) hosts.push(a.slice(7));
    else if (/^-h./.test(a)) hosts.push(a.slice(2));
    else {
      const url = /^postgres(?:ql)?:\/\/(?:[^@/]*@)?(\[[^\]]*\]|[^:/?]*)/.exec(a);
      if (url) hosts.push(url[1]);
      const kv = /(?:^|\s)host=([^\s]+)/.exec(a);
      if (kv) hosts.push(kv[1]);
      if (i > 0 && /^\$\{?[A-Za-z_]/.test(a)) hosts.push(LOCAL_MARKER.test(a) ? 'localhost' : null);
    }
  }
  return hosts;
}

function isLocalHost(h) {
  return h !== null && (LOCAL_HOSTS.has(h) || h.startsWith('/') || LOCAL_MARKER.test(h));
}

export function decide(input) {
  if (input?.tool_name !== 'Bash') return null;
  const command = String(input.tool_input?.command ?? '');
  const local = LOCAL_MARKER.test(command);

  const pipe = PIPELINE_WRITE.exec(command);
  if (pipe && !local) return preToolUse('ask', why(`\`flavor-pipeline ${pipe[1]}\` without a local or test database`));

  for (const m of command.matchAll(LIVE_SCRIPT)) {
    if (m[1] !== 'live_ro.py') return preToolUse('ask', why(`the live script \`${m[1]}\``));
  }

  for (const seg of segments(command)) {
    const w = words(seg);
    const s = w.indexOf('supabase');
    if (s !== -1) {
      const rest = w.slice(s + 1).filter((a) => !a.startsWith('-'));
      const sub = rest.join(' ');
      if (/(^| )db push( |$)/.test(sub) || rest.includes('link')) {
        return preToolUse('ask', why('`supabase db push` / `supabase link`'));
      }
    }
    if (w.includes('psql')) {
      if (psqlHosts(seg).some((h) => !isLocalHost(h))) return preToolUse('ask', why('`psql` on a non-local host'));
    }
  }
  return null;
}

if (isMain(import.meta.url)) runHook((input) => decide(input));
