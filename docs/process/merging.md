# Merging pull requests

How PRs get into `main` safely when several agents work in parallel (issue #154).

## Why this exists

On 2026-12-18 `main` broke twice even though every PR was green on its own:

- #138 and #139 were each green, but together they broke a dbt guard test.
- #147 was merged before it was rebased on the latest `main`.

A green check only proves the PR works on the `main` it was tested against. Once another PR merges, that proof
is out of date. The rules below make sure each PR is re-tested on the current `main` before it goes in.

## The merge rules, in plain language

Changed by the owner on 2026-12-19 to cut waiting: most of the time went into re-running 12-17 minute checks
after every merge and into waiting for a merge click.

1. **Auto-merge.** The coordinator turns on auto-merge when it opens a PR (`gh pr merge N --auto --merge`). GitHub
   merges it by itself once all four required checks (`web`, `pipeline`, `secrets`, `docs`) are green. The owner
   reads the PR in the meantime and can turn auto-merge off on the PR page to stop it.
2. **Not auto-merged:** PRs that change the eligibility (dietary safety) core, and PRs whose merge itself changes
   the live database. Under owner authority v3 (owner decision 2026-12-26) the coordinator merges them by hand
   (`gh pr merge N --merge --match-head-commit <sha>`) once CI is green and reviewer-safety has passed, and runs the
   live database step itself: back up the affected tables outside the repo first, run a read-only pre-check, use only
   reviewed helper scripts, and stop and report to the coordinator chat on any mismatch. Live migrations apply before
   the PR that reads the new columns merges.
3. **No "up to date with main" requirement.** A PR merges when its checks were green, even if `main` moved since.
   Every push to `main` runs all checks again, so a rare clash of two green PRs (as with #138 + #139) shows up on
   `main` within one run; the coordinator fixes it at once with a small PR.
   Queued PRs are not updated to `main` one after another (owner, 2026-12-27): an update re-runs CI for nothing when
   nothing conflicts. Before a hand merge the coordinator checks `gh pr view N --json mergeable` (must be
   `MERGEABLE`); only a reported conflict triggers an update. The scribe's append-only logs and the `docs/decisions.md`
   rows go straight to `main` after the merge (rule 5), so PR branches do not collide on them; role agents draft
   decision rows in `.agent-handoff/<issue>/` meanwhile.
4. **Docs-only PRs are fast.** When every changed file is Markdown (except `docs/DESIGN.md`, which the token
   check reads), the `web` and `pipeline` jobs are skipped and report success; `secrets` and `docs` still run.
5. **Markdown and docs images straight to `main`** (owner, 2026-12-27, #325): commits of Markdown, and of images
   (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`) under `docs/` outside `docs/features/`, may be pushed to `main` without a
   PR, except rule docs (CLAUDE.md, AGENTS.md, `docs/features/`, `docs/DESIGN.md`, `.claude/`, `.github/`); see
   `docs/process/hooks.md` (`guard-secrets.mjs`).
6. **Conflicts** (the PR page says "This branch has conflicts that must be resolved"): the coordinator follows
   `.claude/skills/rebase-pr/SKILL.md` and stops and asks the owner about any conflict that is not mechanical.
7. **Agents other than the coordinator never merge into `main` or turn on auto-merge.** Issue agents push
   branches only.

## Wave PRs (history, Sprint 2 wave 5 to Sprint 7)

Replaced on 2026-12-27 by the Batching rule in CLAUDE.md: one PR per screen; dietary-safety and migration PRs
stay separate. Still true from this section: the append-only union merge (step 2) and renumbering build-log
entries that share a number after a merge.

Decided by the owner on 2026-12-18, after a wave of 11 PRs had to be merged one at a time, each followed by an
update and a fresh CI run.

1. Issue agents work in parallel as before, one branch per issue, but **open no PR**. Each agent reports its
   branch, its checks and its notes for the owner.
2. The coordinator creates `wave/<sprint>-<n>` from `main` and merges each issue branch into it in dependency
   order, resolving conflicts once (with `rebase-pr`'s rules: keep both sides only for append-only files,
   otherwise stop and ask). Since 2026-12-26 (PR #302) git keeps both sides by itself for the four append-only files
   (`docs/decisions.md`, `docs/build-log.md`, `docs/known-issues.md`, `docs/process/agent-runs.md`; union merge in
   `.gitattributes`); after such a merge, check that no row was dropped and renumber build-log entries that share a number. Each issue stays a separate commit or commit range, so history shows who did what.
3. The coordinator runs the full checks on the wave branch. An issue that breaks them is taken out of the wave
   and goes into the next one; it never holds the others back.
4. One PR from the wave branch: "Closes #a, #b, …", one section per issue (what was built, evidence, decisions
   for the owner, known issues). It merges once (auto-merge, or by hand under rule 2).
5. **Not in a wave, own PR:** live database changes (for example the first catalog load) and changes to the
   eligibility core (`apps/web/src/engine/eligibility/`). These need the owner's full attention.

## What the `PR status` workflow does

`.github/workflows/pr-status.yml` runs on every push to `main` and whenever a PR is opened, reopened or
pushed to. For each open PR into `main` it checks two things: is the PR behind `main`, and does it conflict?

- Behind or conflicting, and not yet labelled: it adds the `needs-rebase` label and leaves one short comment.
- Up to date again: it removes the label.

It never pushes, never updates a branch and never merges. It uses only the built-in `GITHUB_TOKEN`, with
permission to read code and write PR labels and comments. A push made with `GITHUB_TOKEN` does not start the
CI checks, so if the workflow rebased PRs itself, those PRs would sit without checks. That is why rebasing
stays a step that you (Update branch) or the coordinator (rebase-pr skill) do.

Limits:

- A PR opened from a fork gets a read-only token, so it is labelled on the next push to `main`, not on its own
  events. All PRs in this repo come from branches in the repo, so this should not happen.
- If GitHub is still working out whether a PR conflicts, the workflow leaves the PR alone; the next event
  checks it again.
- Do not add `pr-status (needs-rebase label)` to the required checks. It reports on PRs; it does not test them.

## Branch protection checklist for `main`

This is for the owner to apply or approve. Issue #154 changes no settings. Names below are the exact labels in
the GitHub web UI.

**Part 1: auto-merge.** Repository **Settings** → **General** → section **Pull Requests**:

- [ ] **Allow auto-merge**: on. (Today it is off.)
- [ ] **Always suggest updating pull request branches**: on. This shows the **Update branch** button on every
      PR that is behind. (Today it is off.)

**Part 2: the rule.** Repository **Settings** → **Branches** → **Add classic branch protection rule**:

- [ ] **Branch name pattern**: `main`
- [ ] **Require a pull request before merging**: on.
  - [ ] **Require approvals**: off. You are the only human reviewer, and GitHub does not let an author
        approve their own PR.
- [ ] **Require status checks to pass before merging**: on.
  - [ ] **Require branches to be up to date before merging**: off since 2026-12-19 (it was on from 2026-12-18;
        see rule 3).
  - [ ] **Status checks that are required**: type each name in the search box and select it. They are the job
        names in `.github/workflows/ci.yml` as of 2026-12-18:
    - `web (lint, unit, build, e2e)`
    - `pipeline (ruff, pytest, migrate, load + dbt build on fixtures and on the seed catalog)`
    - `secrets (gitleaks over full git history)`
    - `docs (English-only check)`
- [ ] **Allow force pushes**: off (the default). Force pushes are still allowed on PR branches; this only
      protects `main`.
- [ ] **Allow deletions**: off (the default).
- [ ] Click **Create**.

Since 2026-12-25 the `pipeline (...)` check is a small summary job: the real work runs in three parallel jobs
(`pipeline tests`, `pipeline fixtures`, `pipeline seed catalog`), and the summary job passes only when all three
passed, or all three were skipped because the PR changed no pipeline-relevant file. Those three names are not
required checks; the summary job covers them. Since 2026-12-26 `pipeline tests` runs as shards, five since 2026-12-29
(`pipeline tests (ruff, pytest shard i/5)`); the summary job passes only when every shard passed. The web job runs its Playwright e2e step only when UI-relevant
files changed (see the `changes` job in `ci.yml`); every check runs in full on pushes to `main`.

If a job in `ci.yml` is ever renamed, its old name stays required and every PR waits for a check that never
comes. When that happens, update the list under **Status checks that are required** in the same week.

**After applying,** with protection on and auto-merge allowed, you can click **Enable auto-merge** on a PR:
GitHub merges it by itself once all four checks are green.
