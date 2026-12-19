// Run: node --test .claude/hooks/*.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decide } from './ask-live-db.mjs';

const decision = (command) =>
  decide({ tool_name: 'Bash', tool_input: { command } })?.hookSpecificOutput?.permissionDecision ?? 'none';

test('asks before commands that could change the live database', () => {
  for (const c of [
    'uv run --project pipeline flavor-pipeline migrate',
    'uv run --project pipeline flavor-pipeline load --staging-dir x',
    'uv run --project pipeline flavor-pipeline publish',
    'uv run --project pipeline flavor-pipeline all --skip-fetch',
    'uv run --project pipeline flavor-pipeline --offline all',
    'uv run --project pipeline flavor-pipeline dbt build',
    'uv run --project pipeline python -m flavor_pipeline.cli migrate',
    'set -a; . ../live.env; uv run python ../handoff/live_migrate.py',
    'python3 live_run.py',
    'npx supabase db push',
    'supabase --workdir ../.. db push',
    'npx supabase link --project-ref abcdef',
    'psql -h db.example.supabase.co -U postgres',
    'psql "postgresql://postgres:pw@db.example.supabase.co:5432/postgres" -c "select 1"',
    'psql "$DATABASE_URL" -c "select 1"',
  ]) {
    assert.equal(decision(c), 'ask', c);
  }
});

test('the ask reason says the owner must confirm', () => {
  const out = decide({ tool_name: 'Bash', tool_input: { command: 'flavor-pipeline publish' } });
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /owner must confirm/);
});

test('allows local, test and read-only database work without asking', () => {
  for (const c of [
    'DATABASE_URL=postgresql://postgres:postgres@localhost:5432/flavor_hunter uv run --project pipeline flavor-pipeline migrate',
    'DATABASE_URL=postgresql://u@127.0.0.1/fh uv run --project pipeline flavor-pipeline all --offline',
    'DATABASE_URL="$FH_TEST_DATABASE_URL" uv run --project pipeline flavor-pipeline load',
    'uv run --project pipeline flavor-pipeline run --offline',
    'uv run --project pipeline flavor-pipeline stage --staging-dir x',
    'uv run --project pipeline flavor-pipeline export-catalog --out x.json',
    'uv run --project pipeline pytest pipeline/tests',
    'uv run python ../handoff-2026-12-19/live_ro.py "select count(*) from dim_dish"',
    'npm run db:start && npm run db:reset',
    'npx supabase status',
    'psql -h localhost -U postgres -c "select 1"',
    'psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -c "select 1"',
    'psql -d fh_test_abc -c "select 1"',
    'git log --oneline',
  ]) {
    assert.equal(decision(c), 'none', c);
  }
});

test('ignores other tools', () => {
  assert.equal(decide({ tool_name: 'Read', tool_input: { file_path: 'live_migrate.py' } }), null);
});
