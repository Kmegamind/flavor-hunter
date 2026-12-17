# Sprints

Sprint plans (Step 6) and a short retro at the end of each sprint.

| File | What |
|---|---|
| [`sprint-plan.md`](sprint-plan.md) | Six one-week sprints: goals, issues, parallel waves, exit criteria, dependency graphs, critical path, owner tasks |
| [`backlog.yaml`](backlog.yaml) | One entry per GitHub issue (id, title, labels, milestone, depends_on, size, owner_input, body) |
| [`coverage.md`](coverage.md) | Every acceptance criterion mapped to its issue(s) |
| `sprint-N-retro.md` | Written by each sprint-close issue |

Issues are created from `backlog.yaml` by `scripts/create_github_backlog.py` (dry run by default; see the end of
`sprint-plan.md`).
