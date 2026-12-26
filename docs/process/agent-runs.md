# Agent runs

One row per issue that went through the agent-to-agent pipeline (`agents.md`), written by the `scribe`. Numbers
come from the handoff files; a blank cell means not measured, never a guess.

| Date | Issue | Roles run | Review rounds | Blocking / minor findings (correctness, safety, design, a11y) | Test change requests | CI reruns | Wall time | Tokens | Notes |
|---|---|---|---|---|---|---|---|---|---|
| 2026-12-25 | #252 | test-writer, implementer, reviewer-correctness, reviewer-safety, reviewer-design, reviewer-a11y, scribe | 4 (implementer rounds 1 to 4) | correctness 2 / 7, safety 1 / 1, design 1 / 5, a11y 1 / 5 | 2 | | | | Correctness PASS in round 3, a11y PASS in round 2; safety and design not re-run after their CHANGES (safety's blocking gap accepted by the owner, #266; design's fixed by new screenshots). |
| 2026-12-25 | #266 | spec-writer, test-writer, implementer, reviewer-correctness, reviewer-safety, scribe | 3 (implementer rounds 1 to 3) | correctness 2 / 5, safety 1 / 3 | 2 (round 1: 8 requests and 1 new test; round 3: 1) | | | | Correctness CHANGES then PASS; safety CHANGES then PASS (round 2 minor was pinned by test-writer round 7). Owner answers on one-answer-once, 1,000-seed cap test, old Nope, starter cards and Picks Refreshed wording. Merge gate: #281 first. |
| 2026-12-26 | #286 | test-writer, implementer, reviewer-correctness, reviewer-safety, scribe | 3 (implementer rounds 1 to 3) | correctness 1 / 3, safety 0 / 1 | 2 (8 fixture cases in round 1 and again in round 3; no assertion changed) | | | | Correctness CHANGES and safety PASS, both on `1314efe`; no re-review on file for the round 3 fix (`da6da36`, `7801f01`). Onboarding replacements moved to #250. No migration. |
| 2026-12-26 | #285 | spec-writer, test-writer, implementer, reviewer-correctness, reviewer-design, scribe | 1 | correctness 0 / 3, design 0 / 3 | 1 | | 12 h 03 min | | Both reviews PASS. Wall time is from tests.md (2026-12-25 23:59) to the last review (2026-12-26 12:02) and includes overnight idle time. Safety and a11y reviews not run. Design also noted one out-of-scope item (Swipe layout, issue 222). |
