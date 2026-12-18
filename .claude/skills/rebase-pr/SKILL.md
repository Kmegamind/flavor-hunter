---
name: rebase-pr
description: Use when a flavor-hunter pull request is labelled needs-rebase, is behind main, shows "This branch has conflicts that must be resolved", or the owner asks to rebase, update or "get PR #N ready to merge" after other PRs were merged.
---

# Rebase a PR on main

## Overview

A PR that was green on an older `main` proves nothing about the current one. This procedure moves the PR onto
`origin/main`, resolves only the conflicts that are mechanical, re-tests, and hands the PR back to the owner,
who merges from the web UI. **You never merge, and you never guess a conflict.**

## Procedure

1. **Read the PR.** `gh pr view N --json headRefName,baseRefName,labels,mergeable,mergeStateStatus`.
   The base must be `main`. Note the branch name.
2. **Get the branch and the latest main**, in a checkout where `git status` is clean.
   ```bash
   git fetch origin
   git switch <branch> 2>/dev/null || git switch -c <branch> origin/<branch>
   git merge --ff-only origin/<branch>   # fails if the local copy diverged: stop and ask
   git rebase origin/main
   ```
3. **For each conflicted file** (`git diff --name-only --diff-filter=U`):
   - On the append-only list below → `python3 .claude/skills/rebase-pr/keep_both.py <file>`. It keeps
     main's lines, then the PR's, and stages the file. It refuses (non-zero exit, file untouched) when a hunk
     changes or removes an existing line, or when an inserted block would leave unbalanced brackets.
   - Anything else, or `keep_both.py` refused → **stop.** `git rebase --abort`, then report to the owner
     (format below). Do not pick a side, do not merge the two by hand, do not push.
   - Then `GIT_EDITOR=true git rebase --continue`; repeat for each commit that conflicts.
4. **Check the result.** `git diff origin/main --stat` must list only the PR's own files, and
   `git grep -n '^<<<<<<<\|^>>>>>>>'` must find nothing. Then type-check or parse every resolved file before
   continuing (`cd apps/web && npx tsc --noEmit` for `.ts`; `node --check` for `.mjs`; `python3 -m py_compile`
   for `.py`). A merge can exit 0 and still not compile (#165). If it fails, `git rebase --abort` and report.
5. **Re-run the checks for the files changed** (`git diff origin/main --name-only`), table below. Read the
   output; a red check means stop and report, not push.
6. **Push.** `git push --force-with-lease origin <branch>`. Never a plain `--force`; never push to `main`.
7. **Wait for CI.** `gh pr checks N --watch`. All four required checks must pass:
   `web (lint, unit, build, e2e)`, `pipeline (...)`, `secrets (gitleaks over full git history)`,
   `docs (English-only check)`. If one fails, fix it on the branch (same rules) or stop and report.
8. **Label.** The `PR status` workflow removes `needs-rebase` by itself after the push. Confirm with
   `gh pr view N --json labels`; if it is still on and `gh pr view N --json mergeStateStatus` is not `BEHIND`
   or `DIRTY`, remove it: `gh pr edit N --remove-label needs-rebase`.
9. **Report** "ready to merge" (format below). If `main` moved again meanwhile, start over from step 2.

## Append-only files (keep both sides)

| File | Why both sides are safe |
|---|---|
| `apps/web/tests/db/helpers.ts` | each user table adds its own `USER_TABLE_FIXTURES` entry |
| `.env.example` | each feature adds its own variable names |
| `docs/build-log.md`, `docs/decisions.md`, `docs/known-issues.md` | dated entries, each PR adds its own |

Only when both sides *added* lines. Two PRs editing the same existing line in these files is a real conflict.

## Checks by changed path

| Changed | Run (repo root unless noted) |
|---|---|
| `apps/web/**` | `cd apps/web && npm ci && npm run lint && npx vitest run && npm run build` (DB tests and e2e: CI) |
| `pipeline/**`, `supabase/migrations/**` | `uv run --project pipeline ruff check pipeline && uv run --project pipeline pytest pipeline/tests` |
| `.github/scripts/**` | `node --test .github/scripts/*.test.mjs` |
| `.claude/skills/rebase-pr/**` | `python3 -m unittest discover -s .claude/skills/rebase-pr -p 'test_*.py'` |
| any `.md`, `.yml`, `.ts`, `.py`, `.sql` | `git grep -nP '[\x{4e00}-\x{9fff}\x{3000}-\x{303f}\x{ff00}-\x{ffef}]'` finds nothing |

The local Supabase stack is shared; do not start it just for a rebase. CI's `web` job runs the DB tests.

## Report formats

**Ready:** `PR #N rebased on main (<short sha>). Conflicts: <none | file: kept both sides>. Local checks:
<commands: result>. CI: all four checks green. needs-rebase label: removed. Ready to merge.`

**Stopped:** `PR #N not rebased. Conflict in <file> (<lines>): main says <X>, the PR says <Y>. This needs your
decision: <the question, in plain words>. Nothing was pushed.`

## Red flags: stop

| Thought | Reality |
|---|---|
| "One side is obviously right" | Outside the append-only list, you are deciding for the owner. Stop and ask. |
| "The owner is in a hurry, I'll merge it" | Agents never merge. Hand it back as "ready to merge". |
| "keep_both.py refused, I'll just edit it by hand" | The refusal means it is not append-only. Stop. |
| "CI will catch it, skip local checks" | Run the checks for the changed paths first; push only green work. |
| "`git push --force` is fine" | `--force-with-lease` only; it refuses if someone else pushed meanwhile. |
| "Three checks are green, good enough" | Four are required, `secrets` included. |
