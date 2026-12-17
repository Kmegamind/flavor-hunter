import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Runs the design token check (docs/design/check_tokens.mjs) as part of `npm test`, so CI fails when
// tokens.css, docs/design/token-map.json, docs/DESIGN.md and the measured prototype values disagree,
// when a contrast pair drops below WCAG AA, or when app code hard-codes a colour or arbitrary size.
const script = path.resolve(__dirname, "../../../../docs/design/check_tokens.mjs");

describe("design tokens", () => {
  it("match the token map, DESIGN.md and the prototype, with AA contrast and no hard-coded values", () => {
    const run = spawnSync(process.execPath, [script], { encoding: "utf8" });
    const output = `${run.stdout}${run.stderr}`;
    expect(output).toMatch(/0 problem\(s\)/);
    expect(run.status, output).toBe(0);
  });
});
