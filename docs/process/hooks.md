# Hooks: automatic guard rails for Claude Code and git

Five small scripts run automatically, so the hard rules in `CLAUDE.md` do not depend on an agent remembering them.
They have no dependencies (Node 24 `.mjs` and POSIX `sh`). Owner approved 2026-12-19. The `ask-live-db` hook was removed on 2026-12-27 (owner): live database steps are no longer
confirmed in a permission prompt; the owner rule in `CLAUDE.md` still applies (the coordinator stops and asks before
any live database change).

## Claude Code hooks (`.claude/settings.json`, committed)

Claude Code runs these for every session started in this repo (or one of its worktrees); the scripts live in
`.claude/hooks/` and are referenced through `$CLAUDE_PROJECT_DIR`. Each one prints nothing and exits 0 when it has
nothing to say, never prints a secret value, and fails open (a bug in a hook never stops the session).

| Hook | Event | What it does |
|---|---|---|
| `guard-secrets.mjs` | PreToolUse: Bash, Read, Grep, Edit, Write, NotebookEdit | **Denies** any touch of a `.env*` file other than `.env.example` (`cat`, `less`, `head`, `tail`, `grep`, `sed`, `source`, `cp`, Read, Edit, Write, Grep path or glob) and environment dumps (`printenv`, bare `env`, `export -p`, `echo $NAME` for names with KEY, SECRET, TOKEN, PASSWORD or DATABASE_URL). **Denies** `git push` to `main` (`origin main`, `HEAD:main`, `+main`, `:main`, `--all`, `--mirror`, or a bare `git push` / `git push origin HEAD` while on `main`). Exception (owner, 2026-12-27): a plain fast-forward `git push origin main` from the main checkout, no force or other options, whose new commits change only plain Markdown docs (not the rule docs `CLAUDE.md`, `AGENTS.md`, `docs/features/`, `docs/DESIGN.md`, and nothing under `.claude/` or `.github/`) or images (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`) under `docs/` outside `docs/features/`; code and rule docs still go through a pull request. The reason tells the model what to do instead. Allowed: `.env.example`, `npm run -s db:env > <scratch file>` and sourcing that scratch file, `node --env-file=...`, pushes of `feat/`, `fix/`, `docs/`, `chore/`, `wave/` branches. |
| `subagent-cleanup.mjs` | SubagentStop | If the stack lock directory named by env `FH_STACK_LOCK` exists, or `supabase status` (from `apps/web`, 7 s limit) reports a running local stack while no lock exists, it adds a warning to the subagent's context: run `npm run db:stop` and remove the lock. It never blocks: per the hooks docs the warning gives the subagent one more turn; on that second stop (`stop_hook_active`) the hook is silent. `FH_STACK_LOCK` has no default; without it only the stack is checked. The coordinator sets it to the lock path it hands to agents. |
| `role-paths.mjs` | PreToolUse: Edit, Write, NotebookEdit, **only for role agents** (in each `.claude/agents/*.md` frontmatter, with the role name as argument) | **Denies** an edit outside the role's files (`docs/process/agents.md`): the test writer edits only test files, the implementer never edits tests or guardrails, reviewers and the release watcher only their handoff file, and so on. Reviewers may also write throwaway scratch files (probes, fuzz tests) in the system temp folder, outside every git checkout (owner, 2026-12-24); a git checkout inside the temp folder is still judged by the role's rules. No role may edit the guardrails (`.claude/`, `.githooks/`, `CLAUDE.md`, `.env*`, `scripts/live/`). Paths are judged relative to the git checkout that holds the file, so worktrees work. `node .claude/hooks/role-paths.mjs --check <role> <git-range>` lists changed files outside a role (it also sees shell writes, which the hook cannot) and exits 1 if there are any. |
| `session-start.mjs` | SessionStart (startup, resume, clear, compact) | Prints the path of the newest `handoff-*/HANDOFF.md` next to the main checkout with "read it first"; nothing if there is none. Path only, never file contents. |

Personal overrides go in `.claude/settings.local.json` (git-ignored). Check the active hooks with `/hooks` in
Claude Code.

## Live database steps without a prompt (owner decision 2026-12-27)

`.claude/settings.json` allows exactly four reviewed helper scripts in `scripts/live/` (moved into the repo by #353,
so a change gets PR review; `live_guard.py` holds the shared guards and is imported, not run). They contain no
secret: each reads `DATABASE_URL` from the git-ignored `.env.live` in the checkout passed as the first argument and
never prints it. No role agent may edit `scripts/live/` (`role-paths.mjs`). Each runs only in this form, from the root
of the main checkout on an up-to-date `main` (so the merged, reviewed version runs), with no `cd` prefix and no
chained commands, so the permission rule matches:

| Step | Command |
|---|---|
| Backup (first) | `python3 scripts/live/live_backup.py . ../live-backups pr<N> <schema.table> [...]` |
| Read-only pre-check and post-check | `uv run --project pipeline python scripts/live/live_ro_q.py . "<select ...>" [...]` |
| Migrate | `python3 scripts/live/live_migrate_wt.py . <PR worktree> --backup pr<N>` |
| Pipeline live run (`flavor-pipeline all --offline --skip-fetch`) | `python3 scripts/live/live_run.py . <PR worktree> <log file> --backup pr<N>` |

- All four scripts first refuse, before any other import, before reading `.env.live` and before connecting, unless
  all of these hold:
  - they run from the main checkout: `git rev-parse --git-dir` equals `--git-common-dir`, so not a worktree;
  - the `<repo>` argument, whose `.env.live` is read, is that same checkout;
  - its `origin` is the Flavor Hunter GitHub repository (https or ssh form);
  - after a forced fetch of `main` into `refs/remotes/origin/main`, `scripts/live/` has no diff against that ref. The
    full ref name is used, so a tag named `origin/main` cannot stand in for it;
  - `scripts/live/` has no uncommitted, untracked or ignored file, and every git call succeeds (fail closed).

  So only the reviewed version on `main` runs. The check is repeated in each script rather than kept in
  `live_guard.py`, so an edited guard cannot drop it. The scripts write no bytecode. Their own folder stays off
  `sys.path`, and `live_guard.py` is executed from its source, so neither a planted module nor a forged `.pyc` can run.
  Out of scope: `uv run --project pipeline` (used for `live_ro_q.py`) syncs the project and lets Python run the
  venv's `.pth` files and any `sitecustomize` before the script's first line. Code planted in the main checkout's
  `pipeline/.venv` or `pipeline/src` therefore runs before the check. Keep the main checkout's venv as `uv sync`
  makes it.
- **`.env.live` exists only in the main checkout** (git-ignored). Never copy it into a worktree or anywhere else;
  the live scripts read it from the main checkout only.
- `live_migrate_wt.py` and `live_run.py` (through `live_guard.py`) then refuse before touching the database unless
  `../live-backups/pr<N>-*.dump` exists, is not empty and is less than 2 hours old; the PR worktree has no uncommitted
  or untracked files under `supabase/`, `pipeline/` or `data/`; its HEAD is pushed and contains current `origin/main`
  (fetched fresh, #389); and it is the head of exactly one open pull request whose four required checks are green.
- `live_ro_q.py` connects with `default_transaction_read_only=on`, runs each query in a read-only transaction that is
  rolled back, and refuses a query with more than one statement.
- Not allowed, still on approval: raw `psql`, `supabase db push`, any delete, truncate or drop outside a reviewed
  migration, and any other `live_*.py` until the owner adds it here and to the allow list.
- The rules in CLAUDE.md still apply every time: backup, read-only pre-check, migration-order check, post-check, and
  stop and report to the coordinator chat on any mismatch. If the auto-mode check still blocks a matching call, fall
  back to asking the owner (CLAUDE.md, live database steps).
- Reviewed versions: the copies on `main`; a change goes through a PR like any code. The guards are tested in
  `pipeline/tests/test_live_guard.py` (no database connection). Since #366 the reviewed-copy check also refuses any
  index flag on `scripts/live/` (skip-worktree, assume-unchanged), runs git with `--no-replace-objects`,
  `core.fsmonitor=false` and `core.hooksPath=/dev/null`, refuses files that `origin/main` does not hold, and compares
  each file's bytes with its `origin/main` blob, so an edit cannot hide behind index flags, stat settings, replace refs
  or git hooks. The check trusts the local `.git/` directory: someone who can write files under `.git/` (config,
  objects, index or refs, e.g. pointing `refs/remotes/origin/main` at their own commit) or run code on this machine
  can bypass any in-repo check, so that is out of scope (review round 2 of #380; `docs/known-issues.md`).
  sha256 as merged by #389: `live_guard.py` 0d3d075f…8bb8; the other four unchanged since #366. As merged by #366:
  `live_backup.py` fe059032…f79d, `live_ro_q.py` 4f47a92b…d72e, `live_migrate_wt.py` ef4157d2…63a9, `live_run.py`
  0e8f82e3…fd1e, `live_guard.py` cac699e9…aee7. As merged by #353: `live_backup.py` 7962f0f1…1d4b, `live_ro_q.py` d3ca5600…a677,
  `live_migrate_wt.py` bf6aa341…7177, `live_run.py` 92f80e23…139e. Before #353 added the main-checkout check they were the versions reviewed
  on 2026-12-27: `live_backup.py` 2ba1b35e…1634, `live_ro_q.py` 8a5e27c2…48b1, `live_migrate_wt.py` c1aa9587…5364,
  `live_run.py` ff37eee8…0ce7. The old copies in `../handoff-2026-12-19/` are no longer allowed and are deleted after
  the cutover.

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
(deny, allow, silent), and runs the pre-commit hook in a throwaway git repo. It runs inside `npm test` in
`apps/web` (script `test:hooks`), so the CI `web` job runs it on every code PR; any change to these files is not
Markdown, so it never takes the docs-only fast lane.
