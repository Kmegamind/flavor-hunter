// Unit tests for the PR status logic (issue #154). Run: node --test .github/scripts/
import assert from "node:assert/strict";
import { test } from "node:test";

import { LABEL, MARKER, classify, decide, run } from "./pr-status.mjs";

test("classify: a PR with conflicts is 'conflict', even when it is also behind", () => {
  assert.equal(classify({ behindBy: 3, mergeable: false, mergeableState: "dirty" }), "conflict");
  assert.equal(classify({ behindBy: 0, mergeable: null, mergeableState: "dirty" }), "conflict");
});

test("classify: a PR missing commits from main is 'behind'", () => {
  assert.equal(classify({ behindBy: 1, mergeable: true, mergeableState: "clean" }), "behind");
  // GitHub only reports mergeable_state "behind" when branch protection requires up-to-date branches,
  // so behind_by from the compare API is what counts; "behind" alone is enough too.
  assert.equal(classify({ behindBy: 0, mergeable: true, mergeableState: "behind" }), "behind");
  // Still computing mergeability, but we already know it is behind.
  assert.equal(classify({ behindBy: 2, mergeable: null, mergeableState: "unknown" }), "behind");
});

test("classify: up to date and no conflicts is 'current', whatever the checks say", () => {
  for (const mergeableState of ["clean", "unstable", "blocked", "has_hooks", "draft"]) {
    assert.equal(classify({ behindBy: 0, mergeable: true, mergeableState }), "current");
  }
});

test("classify: still computing and not behind is 'unknown'", () => {
  assert.equal(classify({ behindBy: 0, mergeable: null, mergeableState: "unknown" }), "unknown");
  assert.equal(classify({ behindBy: null, mergeable: true, mergeableState: "clean" }), "unknown");
});

test("decide: label and one comment the first time a PR needs a rebase", () => {
  assert.deepEqual(decide("behind", false), { addLabel: true, removeLabel: false, comment: true });
  assert.deepEqual(decide("conflict", false), { addLabel: true, removeLabel: false, comment: true });
});

test("decide: no second comment while the label is still on", () => {
  assert.deepEqual(decide("behind", true), { addLabel: false, removeLabel: false, comment: false });
  assert.deepEqual(decide("conflict", true), { addLabel: false, removeLabel: false, comment: false });
});

test("decide: remove the label once the PR is current again", () => {
  assert.deepEqual(decide("current", true), { addLabel: false, removeLabel: true, comment: false });
  assert.deepEqual(decide("current", false), { addLabel: false, removeLabel: false, comment: false });
});

test("decide: change nothing while mergeability is unknown", () => {
  assert.deepEqual(decide("unknown", true), { addLabel: false, removeLabel: false, comment: false });
  assert.deepEqual(decide("unknown", false), { addLabel: false, removeLabel: false, comment: false });
});

/** A fake GitHub REST client: answers from `prs` and records every write. */
function fakeGitHub(prs) {
  const writes = [];
  const byNumber = new Map(prs.map((pr) => [pr.number, pr]));
  return {
    writes,
    async request(method, path, body) {
      if (method !== "GET") {
        writes.push({ method, path, body });
        return {};
      }
      if (path.startsWith("/repos/o/r/pulls?")) return prs.map((pr) => ({ number: pr.number, base: { ref: pr.base } }));
      let m = path.match(/^\/repos\/o\/r\/pulls\/(\d+)$/);
      if (m) {
        const pr = byNumber.get(Number(m[1]));
        return {
          number: pr.number,
          state: pr.state ?? "open",
          base: { ref: pr.base },
          head: { sha: `sha${pr.number}` },
          mergeable: pr.mergeable,
          mergeable_state: pr.mergeableState,
          labels: (pr.labels ?? []).map((name) => ({ name })),
        };
      }
      m = path.match(/^\/repos\/o\/r\/compare\/main\.\.\.sha(\d+)$/);
      if (m) return { behind_by: byNumber.get(Number(m[1])).behindBy };
      throw new Error(`unexpected request ${method} ${path}`);
    },
  };
}

const quiet = { log() {} };
const noSleep = async () => {};

test("run: labels and comments on a behind PR, unlabels a current one, skips other bases", async () => {
  const gh = fakeGitHub([
    { number: 1, base: "main", behindBy: 2, mergeable: true, mergeableState: "clean" },
    { number: 2, base: "main", behindBy: 0, mergeable: true, mergeableState: "clean", labels: [LABEL] },
    { number: 3, base: "release", behindBy: 5, mergeable: false, mergeableState: "dirty" },
    { number: 4, base: "main", behindBy: 0, mergeable: false, mergeableState: "dirty", labels: [LABEL] },
  ]);
  const results = await run({ github: gh, owner: "o", repo: "r", base: "main", sleep: noSleep, logger: quiet });

  assert.deepEqual(
    results.map((r) => [r.number, r.state]),
    [
      [1, "behind"],
      [2, "current"],
      [4, "conflict"],
    ],
  );
  assert.deepEqual(gh.writes, [
    { method: "POST", path: "/repos/o/r/issues/1/labels", body: { labels: [LABEL] } },
    { method: "POST", path: "/repos/o/r/issues/1/comments", body: { body: gh.writes[1].body.body } },
    { method: "DELETE", path: `/repos/o/r/issues/2/labels/${encodeURIComponent(LABEL)}`, body: undefined },
  ]);
  assert.match(gh.writes[1].body.body, new RegExp(MARKER));
  assert.match(gh.writes[1].body.body, /behind `main`/);
});

test("run: only the given PR on a pull_request event, and never a write that pushes code", async () => {
  const gh = fakeGitHub([
    { number: 7, base: "main", behindBy: 0, mergeable: false, mergeableState: "dirty" },
    { number: 8, base: "main", behindBy: 9, mergeable: true, mergeableState: "clean" },
  ]);
  await run({ github: gh, owner: "o", repo: "r", base: "main", prNumbers: [7], sleep: noSleep, logger: quiet });
  assert.deepEqual(
    gh.writes.map((w) => [w.method, w.path]),
    [
      ["POST", "/repos/o/r/issues/7/labels"],
      ["POST", "/repos/o/r/issues/7/comments"],
    ],
  );
  assert.match(gh.writes[1].body.body, /conflicts with `main`/);
  // Only label and comment endpoints are ever written to: no refs, merges or branch updates.
  for (const w of gh.writes) assert.match(w.path, /^\/repos\/o\/r\/issues\/\d+\/(labels|comments)/);
});

test("run: waits for GitHub to compute mergeability, then leaves an unknown PR alone", async () => {
  const gh = fakeGitHub([
    { number: 5, base: "main", behindBy: 0, mergeable: null, mergeableState: "unknown", labels: [LABEL] },
  ]);
  let sleeps = 0;
  const results = await run({
    github: gh,
    owner: "o",
    repo: "r",
    base: "main",
    sleep: async () => {
      sleeps += 1;
    },
    logger: quiet,
  });
  assert.equal(results[0].state, "unknown");
  assert.ok(sleeps >= 1, "polls again while mergeable is null");
  assert.deepEqual(gh.writes, []);
});

test("run: skips a PR that is closed by the time it is checked", async () => {
  const gh = fakeGitHub([{ number: 6, base: "main", state: "closed", behindBy: 3, mergeable: true, mergeableState: "clean" }]);
  const results = await run({ github: gh, owner: "o", repo: "r", base: "main", prNumbers: [6], sleep: noSleep, logger: quiet });
  assert.deepEqual(results, []);
  assert.deepEqual(gh.writes, []);
});
