# Hooks: automatic guard rails for Claude Code and git

Six small scripts run automatically, so the hard rules in `CLAUDE.md` do not depend on an agent remembering them.
They have no dependencies (Node 24 `.mjs` and POSIX `sh`). Owner approved 2026-12-19.

## Claude Code hooks (`.claude/settings.json`, committed)

Claude Code runs these for every session started in this repo (or one of its worktrees); the scripts live in
`.claude/hooks/` and are referenced through `$CLAUDE_PROJECT_DIR`. Each one prints nothing and exits 0 when it has
nothing to say, never prints a secret value, and fails open (a bug in a hook never stops the session).

| Hook | Event | What it does |
|---|---|---|
| `guard-secrets.mjs` | PreToolUse: Bash, Read, Grep, Edit, Write, NotebookEdit | **Denies** any touch of a `.env*` file other than `.env.example` (`cat`, `less`, `head`, `tail`, `grep`, `sed`, `source`, `cp`, Read, Edit, Write, Grep path or glob) and environment dumps (`printenv`, bare `env`, `export -p`, `echo $NAME` for names with KEY, SECRET, TOKEN, PASSWORD or DATABASE_URL). **Denies** `git push` to `main` (`origin main`, `HEAD:main`, `+main`, `:main`, `--all`, `--mirror`, or a bare `git push` / `git push origin HEAD` while on `main`). The reason tells the model what to do instead. Allowed: `.env.example`, `npm run -s db:env > <scratch file>` and sourcing that scratch file, `node --env-file=...`, pushes of `feat/`, `fix/`, `docs/`, `chore/`, `wave/` branches. |
| `ask-live-db.mjs` | PreToolUse: Bash | Returns **ask** (the human confirms in the permission prompt) for commands that could change the live database: `flavor-pipeline migrate`, `load`, `publish`, `all`, `dbt` (also `python -m flavor_pipeline.cli ...`) unless the command names a local or test database (`localhost`, `127.0.0.1`, `FH_TEST_DATABASE_URL`, `fh_test_`); any script named `live_*` except the read-only `live_ro.py`; `supabase db push`; `supabase link`; `psql` with a non-local host, or with a connection string from a variable (`psql "$DATABASE_URL"`), whose host the hook cannot see. |
| `subagent-cleanup.mjs` | SubagentStop | If the stack lock directory named by env `FH_STACK_LOCK` exists, or `supabase status` (from `apps/web`, 7 s limit) reports a running local stack while no lock exists, it adds a warning to the subagent's context: run `npm run db:stop` and remove the lock. It never blocks: per the hooks docs the warning gives the subagent one more turn; on that second stop (`stop_hook_active`) the hook is silent. `FH_STACK_LOCK` has no default; without it only the stack is checked. The coordinator sets it to the lock path it hands to agents. |
| `role-paths.mjs` | PreToolUse: Edit, Write, NotebookEdit, **only for role agents** (in each `.claude/agents/*.md` frontmatter, with the role name as argument) | **Denies** an edit outside the role's files (`docs/process/agents.md`): the test writer edits only test files, the implementer never edits tests or guardrails, reviewers and the release watcher only their handoff file, and so on. Reviewers may also write throwaway scratch files (probes, fuzz tests) in the system temp folder, outside every git checkout (owner, 2026-12-24); a git checkout inside the temp folder is still judged by the role's rules. Paths are judged relative to the git checkout that holds the file, so worktrees work. `node .claude/hooks/role-paths.mjs --check <role> <git-range>` lists changed files outside a role (it also sees shell writes, which the hook cannot) and exits 1 if there are any. |
| `session-start.mjs` | SessionStart (startup, resume, clear, compact) | Prints the path of the newest `handoff-*/HANDOFF.md` next to the main checkout with "read it first"; nothing if there is none. Path only, never file contents. |

Personal overrides go in `.claude/settings.local.json` (git-ignored). Check the active hooks with `/hooks` in
Claude Code.

## Git pre-commit hook (`.githooks/pre-commit`)

Runs on **staged files only** and finishes in a few seconds. It fails with `file:line` messages when:

1. a staged `*.md`, `*.ts`, `*.tsx`, `*.py`, `*.sql` or `*.yml` file contains CJK characters (same pattern as the
   CI `docs` job; it reads the staged content);
2. `node docs/design/check_tokens.mjs` fails, when `apps/web/src/` or `docs/DESIGN.md` is staged;
3. `node scripts/check_migration_versions.mjs` fails, when `supabase/migrations/` is staged;
4. ESLint fails on the staged `apps/web` `*.ts` / `*.tsx` files (skipped with a one-line note when
   `apps/web/node_modules` is missing; ESLint reads the working-tree copy).

**Enable it once in each clone** (worktrees share the setting):

```sh
git config core.hooksPath .githooks      # or: cd apps/web && npm run hooks:install
```

`git commit --no-verify` skips the hook. That escape hatch is for the owner only; **agents must never use
`--no-verify`**: fix the reported lines instead. CI runs the same checks, so skipping the hook only delays the failure.

## Tests

`node --test .claude/hooks/*.test.mjs` feeds sample hook input to every script and checks each decision path
(deny, ask, allow, silent), and runs the pre-commit hook in a throwaway git repo. It runs inside `npm test` in
`apps/web` (script `test:hooks`), so the CI `web` job runs it on every code PR; any change to these files is not
Markdown, so it never takes the docs-only fast lane.
