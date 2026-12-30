# Agent-to-agent development

How an issue moves through role-specialised Claude Code agents (issue #239, owner request 2026-12-22). It replaces
"one agent per issue does spec, tests, code and self-review" for product work. The merge rules in `merging.md` and the
Batching rule in CLAUDE.md (one PR per screen) apply.

## Why

- **Tests written by the agent that wrote the code tend to fit the code.** A separate test writer writes the tests
  from the acceptance criteria first, and the implementer cannot edit them.
- **Self-review misses what the author did not think of.** Independent reviewers read the spec, the tests and the
  diff, and form their findings before they read the implementer's explanation.
- **Handoffs through files are checkable.** Every step leaves one file; when something goes wrong, the file shows
  which step let it through. The same files give the process metrics for the portfolio.

## The roles

Definitions live in `.claude/agents/`. Each one names its tools and model, and carries a `PreToolUse` hook
(`.claude/hooks/role-paths.mjs <role>`) that limits which files it may edit.

| Role | Agent | Input | Output | May edit |
|---|---|---|---|---|
| Coordinator | the main session (team lead) | owner decision, issue | issues, worktrees, batch branch, PR | anything; merges only per `merging.md` |
| Spec | `spec-writer` | owner decision, issue | PRD / DESIGN edits, `spec.md` | `docs/` |
| Tests | `test-writer` | `spec.md` | failing tests, `tests.md` | test files only |
| Code | `implementer` | `spec.md`, `tests.md` | code, `impl.md` | everything except tests and guardrails |
| Review | `reviewer-correctness`, `reviewer-safety`, `reviewer-design`, `reviewer-a11y` | `spec.md`, `tests.md`, diff | `review-<kind>.md` | their review file only |
| Analysis | `data-scientist` | issue, data | pre-registration, analysis code, results doc, `analysis.md` | `analysis/`, `docs/research/` |
| CI | `release-watcher` | branch or PR | `release.md` | nothing (git operations only) |
| Record | `scribe` | all handoff files | build log, decisions, known issues, `agent-runs.md` row | those four files |

"Guardrails" are `.claude/`, `.githooks/`, `CLAUDE.md`, `.env*` files and the live database helpers in `scripts/live/`
(no role edits them; a change needs a PR and review, #353).

## The pipeline

```
owner decision
  -> spec-writer -> owner approves the spec (PR or chat)   [skipped on the lean path when the ACs are frozen: CLAUDE.md speed rule 1]
  -> coordinator: issue(s), worktree per issue, stack lock plan
  -> test-writer   (tests fail for the right reason)
  -> implementer   (tests pass, checks green)
  -> reviewers, in parallel with each other and with the full test suite (at most 2 rounds per PR):
     correctness on every code PR; safety only when the diff touches eligibility, dietary data, migrations, RLS or
     auth; one combined design + a11y review only when it touches UI; docs-only PRs get no reviewers
     (lean path for any diff off the dietary paths: one reviewer, one round, CLAUDE.md speed rule 1)
       any "Verdict: CHANGES" -> back to the implementer (round 2)
       still CHANGES after round 2 -> coordinator decides or asks the owner
  -> coordinator merges the issue branches into the screen's batch branch, runs the full checks, opens one PR
  -> release-watcher (PR green; reruns a listed flaky test once)
  -> merge per merging.md (auto-merge, or the coordinator by hand under rule 2)
  -> scribe (build log, decisions, known issues, metrics row)
```

One test-writer and implementer pair works on a whole batch PR (one screen), not one pair per issue, and the scribe
runs once per batch PR.

**Briefs stay narrow** (coordinator default 2026-12-27, to cut tokens): a brief cites the AC ids and the DESIGN
section numbers that apply, and the agent reads only those sections, not the whole of `docs/DESIGN.md` or the feature
files.

**Messages to the coordinator chat** go out only for a merge (one line), a tagged question with a default, a blocker,
or a live-step result; routine state goes into the coordinator's HANDOFF file instead.

Analysis issues use `data-scientist` in place of test writer and implementer, then `reviewer-correctness`.
Docs-only issues use `spec-writer` and the coordinator, without the code steps.

## Handoff files

All in `.agent-handoff/<issue>/` inside the issue's worktree (git-ignored; the coordinator copies them to the
scratchpad before removing a worktree). Each starts with a header:

```
Issue: #<n>   Role: <agent>   Round: <1|2>   Commit: <sha>   Date: <YYYY-MM-DD>
```

| File | Written by | Sections |
|---|---|---|
| `spec.md` | spec-writer | Criteria to build (id, one line) · Files likely touched · Out of scope · Owner gates · Open questions |
| `tests.md` | test-writer | Table: test, file, criterion, command, failure line seen · Criteria not tested and why · Answers to test change requests |
| `impl.md` | implementer | What changed and why · Files · Checks (command, result line) · Screenshots · Owner decisions · Known issues · Test change requests · Review round N answers |
| `review-<kind>.md` | each reviewer | `Verdict: PASS` or `Verdict: CHANGES` · Findings: severity, `file:line`, what, failure scenario, rule |
| `analysis.md` | data-scientist | Question · Pre-registration commit · Re-run commands · Results with intervals · Owner decisions |
| `release.md` | release-watcher | Links · Each check's result · Reruns · Rebases · Time to green |

## Gates that do not change

- The owner approves product scope and every spec change before tests are written.
- Live database changes, eligibility-core changes, pushes to `main`, spending money (LLM runs) and deletions need the
  owner, as in `CLAUDE.md` and `merging.md`. No role agent has a path around them: none may merge, push to `main` or
  read `.env*` files.
- A hook denial is final for every role.

## Enforcement and its limits

- `role-paths.mjs` blocks `Edit`, `Write` and `NotebookEdit` outside a role's files. It cannot see files written
  through the shell, so every reviewer also runs
  `node .claude/hooks/role-paths.mjs --check implementer <test-commit>..HEAD`, which lists changed paths outside the
  role and exits 1 if there are any.
- Reviewers confirm the test writer's tests were only added to, never weakened, after the `test(...)` commit.
- Existing hooks keep working for every role: secrets guard and stack-lock cleanup on stop.

## Running it

**Subagents (default, stable).** The coordinator starts each role with the Agent tool and its `subagent_type`
(for example `implementer`), passing the issue number and the worktree path. Roles run in order for one issue; many
issues run in parallel (about 4 to 5 agents at a time). Reviewers for one issue run in parallel with each other.
The coordinator creates the worktree (`git worktree add ... -b feat/<n>-<slug> origin/main`) so the test writer
and the implementer share it; the `isolation: worktree` frontmatter is not used because it would give each role its
own copy.

**Agent teams (experimental, pilot only).** Teammates can message each other directly (for example implementer and
reviewer), and a shared task list tracks the pipeline. To try it for one session only, start Claude Code with
`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` in the shell; it is not set in the committed settings. Ask the lead to
"spawn a teammate using the implementer agent type". Known limits from the Claude Code docs: teammates get the
role's tools, model and instructions but **not its hooks or skills**, so the path guard does not run inside a team
(the reviewers' `--check` step still catches violations); one team per session, no nested teams, in-process
teammates stop when the session ends, and token use grows with every teammate. Keep one teammate per file area to
avoid overwrites.

**Local Supabase stack.** One stack per machine. A role that needs it takes the lock first
(`mkdir <scratchpad>/stack.lock`), runs `npm run db:start` / `db:reset` and its tests, then `npm run db:stop` and
`rmdir` the lock. The `SubagentStop` hook warns if a role leaves either behind.

**Pipeline database tests** do not use the Supabase stack and need no lock: each test creates and drops its own
throwaway `fh_test_*` database (`pipeline/README.md`). Point them at the local Postgres.app server with
`FH_TEST_DATABASE_URL=postgresql://localhost:5432/postgres`, so they never fall back to `DATABASE_URL`.

## Metrics

The scribe adds one row per batch PR to `agent-runs.md`: issue(s), review rounds, blocking findings, CI reruns
(token and wall-time columns only when they were measured). After the pilot (two issues), the coordinator compares them
with the one-agent-per-issue flow on: blocking findings caught before CI, CI failures after review, owner
round-trips, wall time and tokens. The owner decides whether to keep the pipeline for all product work.
