# Agent runs

One row per issue that went through the agent-to-agent pipeline (`agents.md`), written by the `scribe`. Numbers
come from the handoff files; a blank cell means not measured, never a guess.

| Date | Issue | Roles run | Review rounds | Blocking / minor findings (correctness, safety, design, a11y) | Test change requests | CI reruns | Wall time | Tokens | Notes |
|---|---|---|---|---|---|---|---|---|---|
| 2026-12-25 | #252 | test-writer, implementer, reviewer-correctness, reviewer-safety, reviewer-design, reviewer-a11y, scribe | 4 (implementer rounds 1 to 4) | correctness 2 / 7, safety 1 / 1, design 1 / 5, a11y 1 / 5 | 2 | | | | Correctness PASS in round 3, a11y PASS in round 2; safety and design not re-run after their CHANGES (safety's blocking gap accepted by the owner, #266; design's fixed by new screenshots). |
