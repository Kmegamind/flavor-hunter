## What and why

<!-- One GitHub issue per PR. Link it: "Closes #NN". Cite the AC ids this PR satisfies. -->

## Checks run

<!-- Paste the result lines, not "passed". -->
- [ ] `cd apps/web && npm run lint && npm test && npm run build && npm run test:e2e`
- [ ] Pipeline / analysis checks, if touched

## UI changes (required when any screen changes; see docs/DESIGN.md section 10)

- [ ] Screenshots of every touched screen and state at 390 x 844, light and dark, 1x, each next to the matching prototype reference from `docs/design/reference/`
- [ ] Output of `node docs/design/check_tokens.mjs` (0 problems)
- [ ] Intentional differences from the reference, each with its reason (audit row, AC id or DESIGN.md section)
- [ ] Approved screenshots committed to `docs/design/app/`

| Screen / state | Prototype reference | App (light) | App (dark) |
|---|---|---|---|
| | | | |

Intentional differences:
-

## Docs

- [ ] `docs/decisions.md` / `docs/build-log.md` updated if this is a decision or a major action
