# Merging pull requests

How PRs get into `main` safely when several agents work in parallel (issue #154).

## Why this exists

On 2026-12-18 `main` broke twice even though every PR was green on its own:

- #138 and #139 were each green, but together they broke a dbt guard test.
- #147 was merged before it was rebased on the latest `main`.

A green check only proves the PR works on the `main` it was tested against. Once another PR merges, that proof
is out of date. The rules below make sure each PR is re-tested on the current `main` before it goes in.

## The merge rules, in plain language

1. **Only merge a PR whose checks are green on the current `main`.** All four required checks (`web`,
   `pipeline`, `secrets`, `docs`) must show a green tick.
2. **A PR with the `needs-rebase` label is not ready.** The label means `main` has moved since the PR was
   tested, or the PR conflicts with `main`. Do not merge it, even if its checks are green.
3. **Merge one PR at a time.** After each merge, the other open PRs fall behind and get the `needs-rebase`
   label within a minute or two. Each one must be brought up to date and re-tested before it is merged.
4. **How to bring a PR up to date:**
   - **No conflicts** (the PR page says "This branch is out-of-date with the base branch"): you can click
     **Update branch** on the PR page yourself, choosing **Update with rebase**. This starts the checks again.
   - **Conflicts** (the PR page says "This branch has conflicts that must be resolved"): ask the coordinator
     agent to "rebase PR #N". It follows `.claude/skills/rebase-pr/SKILL.md`, and stops and asks you about
     any conflict that is not purely mechanical.
5. **Wait for the label to disappear and the checks to go green**, then merge.
6. **Agents never merge into `main`.** Merging a PR is always your click. (The coordinator does merge issue
   branches into a wave branch; see Wave PRs.)

Once branch protection is on (checklist below), GitHub enforces rules 1 to 3: the merge button stays grey
until the PR is up to date and green.

## Wave PRs (from Sprint 2 wave 5)

Decided by the owner on 2026-12-18, after a wave of 11 PRs had to be merged one at a time, each followed by an
update and a fresh CI run.

1. Issue agents work in parallel as before, one branch per issue, but **open no PR**. Each agent reports its
   branch, its checks and its notes for the owner.
2. The coordinator creates `wave/<sprint>-<n>` from `main` and merges each issue branch into it in dependency
   order, resolving conflicts once (with `rebase-pr`'s rules: keep both sides only for append-only files,
   otherwise stop and ask). Each issue stays a separate commit or commit range, so history shows who did what.
3. The coordinator runs the full checks on the wave branch. An issue that breaks them is taken out of the wave
   and goes into the next one; it never holds the others back.
4. One PR from the wave branch: "Closes #a, #b, …", one section per issue (what was built, evidence, decisions
   for the owner, known issues). The owner merges it once.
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
  - [ ] **Require branches to be up to date before merging**: on. This is the setting that would have stopped
        #138 + #139 and #147.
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

If a job in `ci.yml` is ever renamed, its old name stays required and every PR waits for a check that never
comes. When that happens, update the list under **Status checks that are required** in the same week.

**After applying,** with protection on and auto-merge allowed, you can click **Enable auto-merge** on a PR:
GitHub merges it by itself once it is up to date and all four checks are green.
