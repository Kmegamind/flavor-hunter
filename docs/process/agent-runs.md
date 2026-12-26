# Agent runs

One row per issue that went through the agent-to-agent pipeline (`agents.md`), written by the `scribe`. Numbers
come from the handoff files; a blank cell means not measured, never a guess.

| Date | Issue | Roles run | Review rounds | Blocking / minor findings (correctness, safety, design, a11y) | Test change requests | CI reruns | Wall time | Tokens | Notes |
|---|---|---|---|---|---|---|---|---|---|
| 2026-12-25 | #252 | test-writer, implementer, reviewer-correctness, reviewer-safety, reviewer-design, reviewer-a11y, scribe | 4 (implementer rounds 1 to 4) | correctness 2 / 7, safety 1 / 1, design 1 / 5, a11y 1 / 5 | 2 | | | | Correctness PASS in round 3, a11y PASS in round 2; safety and design not re-run after their CHANGES (safety's blocking gap accepted by the owner, #266; design's fixed by new screenshots). |
| 2026-12-25 | #266 | spec-writer, test-writer, implementer, reviewer-correctness, reviewer-safety, scribe | 3 (implementer rounds 1 to 3) | correctness 2 / 5, safety 1 / 3 | 2 (round 1: 8 requests and 1 new test; round 3: 1) | | | | Correctness CHANGES then PASS; safety CHANGES then PASS (round 2 minor was pinned by test-writer round 7). Owner answers on one-answer-once, 1,000-seed cap test, old Nope, starter cards and Picks Refreshed wording. Merge gate: #281 first. |
| 2026-12-26 | #282 | test-writer, spec-writer, implementer, reviewer-correctness, reviewer-safety, reviewer-design, scribe | 3 (implementer rounds 1 to 3) | correctness 1 / 7, safety 0 / 4, design 0 / 8 | 2 (TCR-1 e2e setup race; re-ask dialog name) | | about 12 h 45 min (includes an overnight gap) | | Correctness CHANGES then PASS; safety PASS both rounds; design no blocking finding, not re-run. No a11y review file. Round 3 had no DB or e2e run and no further review. Own PR: live-database migration, owner merges. |
