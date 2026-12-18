// PR status (issue #154): flag open PRs that are behind main or conflict with it.
//
// Run by .github/workflows/pr-status.yml. For each open PR into `main` it adds the `needs-rebase` label and one
// short comment when the PR is behind or has conflicts, and removes the label once the PR is current again.
// It only reads PRs and writes labels and comments. It never pushes, updates a branch or merges: pushes made
// with GITHUB_TOKEN do not start CI, so a bot rebase would leave a PR without checks. Rebasing stays manual
// (see .claude/skills/rebase-pr/SKILL.md and docs/process/merging.md).
//
// No dependencies: Node 24's built-in fetch. Tests: node --test .github/scripts/*.test.mjs

export const LABEL = "needs-rebase";
export const MARKER = "<!-- pr-status:needs-rebase -->";

/**
 * Where a PR stands against its base branch.
 * @param {{ behindBy: number | null, mergeable: boolean | null, mergeableState: string }} pr
 * @returns {"conflict" | "behind" | "current" | "unknown"}
 */
export function classify({ behindBy, mergeable, mergeableState }) {
  if (mergeable === false || mergeableState === "dirty") return "conflict";
  // GitHub reports mergeable_state "behind" only when branch protection requires up-to-date branches,
  // so the commit count from the compare API is the main signal.
  if ((behindBy ?? 0) > 0 || mergeableState === "behind") return "behind";
  if (behindBy === null || mergeable === null) return "unknown";
  return "current";
}

/**
 * What to change, given the state and whether the label is already on. One comment per time the label goes on.
 * @param {"conflict" | "behind" | "current" | "unknown"} state
 * @param {boolean} hasLabel
 */
export function decide(state, hasLabel) {
  const needsRebase = state === "conflict" || state === "behind";
  return {
    addLabel: needsRebase && !hasLabel,
    removeLabel: state === "current" && hasLabel,
    comment: needsRebase && !hasLabel,
  };
}

/** The one short comment left when the label goes on. */
export function commentBody(state, base) {
  const what = state === "conflict" ? `conflicts with \`${base}\`` : `is behind \`${base}\``;
  return [
    MARKER,
    `This PR ${what}, so it is labelled \`${LABEL}\`. Rebase it on \`origin/${base}\` and push ` +
      "(see `.claude/skills/rebase-pr/SKILL.md`). The label comes off by itself once the PR is current. " +
      "Do not merge until then.",
  ].join("\n");
}

/** Reads one PR, polling while GitHub is still computing `mergeable` (it starts the computation on read). */
async function readPull(github, owner, repo, number, sleep) {
  let pr;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    pr = await github.request("GET", `/repos/${owner}/${repo}/pulls/${number}`);
    if (pr.state !== "open" || pr.mergeable !== null) break;
    await sleep(3000);
  }
  return pr;
}

/**
 * Checks the given PRs (or every open PR into `base`) and applies the label and comment changes.
 * @param {{ github: { request(method: string, path: string, body?: object): Promise<any> },
 *           owner: string, repo: string, base: string, prNumbers?: number[],
 *           sleep?: (ms: number) => Promise<void>, logger?: { log(msg: string): void } }} options
 */
export async function run({ github, owner, repo, base, prNumbers, sleep = defaultSleep, logger = console }) {
  let numbers = prNumbers;
  if (!numbers) {
    const open = await github.request("GET", `/repos/${owner}/${repo}/pulls?state=open&base=${base}&per_page=100`);
    numbers = open.filter((pr) => pr.base.ref === base).map((pr) => pr.number);
  }

  const results = [];
  for (const number of numbers) {
    const pr = await readPull(github, owner, repo, number, sleep);
    if (pr.state !== "open" || pr.base.ref !== base) continue;

    const compare = await github.request("GET", `/repos/${owner}/${repo}/compare/${base}...${pr.head.sha}`);
    const state = classify({
      behindBy: typeof compare.behind_by === "number" ? compare.behind_by : null,
      mergeable: pr.mergeable,
      mergeableState: pr.mergeable_state,
    });
    const hasLabel = pr.labels.some((label) => label.name === LABEL);
    const action = decide(state, hasLabel);

    const issue = `/repos/${owner}/${repo}/issues/${number}`;
    if (action.addLabel) await github.request("POST", `${issue}/labels`, { labels: [LABEL] });
    if (action.comment) await github.request("POST", `${issue}/comments`, { body: commentBody(state, base) });
    if (action.removeLabel) await github.request("DELETE", `${issue}/labels/${encodeURIComponent(LABEL)}`);

    logger.log(`#${number}: ${state} (behind_by=${compare.behind_by}, mergeable=${pr.mergeable}, ` +
      `mergeable_state=${pr.mergeable_state}) -> ${JSON.stringify(action)}`);
    results.push({ number, state, ...action });
  }
  return results;
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A minimal GitHub REST client on fetch, authenticated with GITHUB_TOKEN. */
export function restClient(token, apiUrl = "https://api.github.com") {
  return {
    async request(method, path, body) {
      const response = await fetch(`${apiUrl}${path}`, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
      return response.status === 204 ? {} : response.json();
    },
  };
}

async function main() {
  const { GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_NAME, GITHUB_EVENT_PATH, GITHUB_API_URL } = process.env;
  const [owner, repo] = GITHUB_REPOSITORY.split("/");
  const base = process.env.PR_STATUS_BASE ?? "main";
  let prNumbers;
  if (GITHUB_EVENT_NAME === "pull_request") {
    const { readFile } = await import("node:fs/promises");
    const event = JSON.parse(await readFile(GITHUB_EVENT_PATH, "utf8"));
    prNumbers = [event.pull_request.number];
  }
  await run({ github: restClient(GITHUB_TOKEN, GITHUB_API_URL), owner, repo, base, prNumbers });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
