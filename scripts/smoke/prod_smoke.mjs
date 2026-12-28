#!/usr/bin/env node
// Signed-out smoke checks against a deployed URL (issue 113, launch checklist). No dependencies; Node 24.
//
// Why: before friends are invited, a quick check that the production deployment answers, points at a Supabase
// project, shows the sign-in buttons, keeps app screens behind sign-in and hides the dev pages. It only sends
// GET requests with no cookies, so it never signs in, never writes and never calls the AI. The signed-in flow
// is the owner's phone smoke test in docs/process/launch-checklist.md.
//
// Usage: node scripts/smoke/prod_smoke.mjs <base URL> [--expect-supabase <https://<ref>.supabase.co>]
//   e.g. node scripts/smoke/prod_smoke.mjs https://flavor-hunter.vercel.app
// The base URL must be https, except for localhost (used by the test).
// Exit 0 when every check passes, 1 otherwise. Prints only check names, status codes and public values.
// Tested in apps/web/src/ci/prod-smoke.test.ts.

const SECRET_PATTERNS = [/(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{32,}/, /sb_secret_[A-Za-z0-9_-]{16,}/];

function usage(message) {
  if (message) console.error(message);
  console.error('Usage: node scripts/smoke/prod_smoke.mjs <base URL> [--expect-supabase <url>]');
  process.exit(1);
}

const args = process.argv.slice(2);
let baseArg;
let expectSupabase;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--expect-supabase') expectSupabase = args[++i] ?? usage('--expect-supabase needs a URL');
  else if (!baseArg) baseArg = args[i];
  else usage(`Unexpected argument: ${args[i]}`);
}
if (!baseArg) usage();

let base;
try {
  base = new URL(baseArg);
} catch {
  usage(`Not a URL: ${baseArg}`);
}
const local = base.hostname === 'localhost' || base.hostname === '127.0.0.1';
if (base.protocol !== 'https:' && !(local && base.protocol === 'http:')) usage('The base URL must be https.');

async function get(path) {
  const res = await fetch(new URL(path, base), { redirect: 'manual', headers: { 'user-agent': 'fh-smoke' } });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

const checks = [
  [
    'GET /api/health answers ok with a Supabase URL and no secret',
    async () => {
      const r = await get('/api/health');
      if (r.status !== 200) return `status ${r.status}`;
      if (r.headers.get('cache-control') !== 'no-store') return 'cache-control is not no-store';
      if (SECRET_PATTERNS.some((p) => p.test(r.text))) return 'the body holds a secret-key pattern';
      let body;
      try {
        body = JSON.parse(r.text);
      } catch {
        return 'the body is not JSON';
      }
      if (body.status !== 'ok') return `status field is ${JSON.stringify(body.status)}`;
      if (typeof body.supabaseUrl !== 'string' || !/^https:\/\//.test(body.supabaseUrl)) {
        return 'supabaseUrl is missing or not https (is NEXT_PUBLIC_SUPABASE_URL set for Production?)';
      }
      if (expectSupabase && body.supabaseUrl.replace(/\/+$/, '') !== expectSupabase.replace(/\/+$/, '')) {
        return `supabaseUrl is ${body.supabaseUrl}, expected ${expectSupabase}`;
      }
      return `ok (${body.supabaseUrl})`;
    },
  ],
  [
    'GET /welcome shows both sign-in buttons',
    async () => {
      const r = await get('/welcome');
      if (r.status !== 200) return `status ${r.status}`;
      for (const label of ['Continue with Google', 'Continue with email']) {
        if (!r.text.includes(label)) return `"${label}" not found`;
      }
      return 'ok';
    },
  ],
  [
    'GET /today without a session redirects to /welcome',
    async () => {
      const r = await get('/today');
      if (r.status < 300 || r.status > 399) return `status ${r.status}, expected a redirect`;
      const location = r.headers.get('location') ?? '';
      if (new URL(location, base).pathname !== '/welcome') return `redirects to ${location}`;
      return 'ok';
    },
  ],
  [
    'GET /privacy is public',
    async () => {
      const r = await get('/privacy');
      return r.status === 200 ? 'ok' : `status ${r.status}`;
    },
  ],
  [
    'GET /dev/ui is hidden on production (404)',
    async () => {
      const r = await get('/dev/ui');
      return r.status === 404 ? 'ok' : `status ${r.status} (is this a preview deployment, not Production?)`;
    },
  ],
];

let failed = 0;
for (const [name, run] of checks) {
  let result;
  try {
    result = await run();
  } catch (err) {
    result = `request failed: ${err instanceof Error ? err.message : String(err)}`;
  }
  const pass = result === 'ok' || result.startsWith('ok (');
  if (!pass) failed++;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${pass && result !== 'ok' ? ` ${result.slice(3)}` : pass ? '' : `: ${result}`}`);
}
console.log(failed ? `${failed} of ${checks.length} checks failed.` : `All ${checks.length} checks passed.`);
process.exit(failed ? 1 : 0);
