// `npm run eval:score -- --in <export.json> [--out <scores.csv>] [--popular-m 1|3|10]` (#99, AC-11-24).
//
// Scores every rated dish of every rater in a study export with the three rankers (full, region-only, popular; plus
// the popular m = 1 / m = 10 sensitivity variants) and writes what the harness in analysis/model_eval/ (#94) reads:
//   <out>                      scores: study_id, dish_id, ranker, score
//   <out stem>.participants.csv study_id, consent_order, status[, group]
//   <out stem>.ratings.csv      study_id, dish_id, answer, would_try, stratum, eligible
//   <out stem>.meta.json        hashes for the freeze record (plan §10): input export, engine_config, git commit
// Then: uv run --project analysis python analysis/model_eval/evaluate.py --participants ... --ratings ... --scores ...
//
// The export format is documented in src/engine/eval/export.ts. Outputs hold study answers: they must not be
// committed, so the script refuses an output path inside the repo that git does not ignore. The default,
// data/staging/model_eval/, is git-ignored. No network, no database, no API calls.
//
// Node runs this file directly (built-in type stripping). The engine modules use extensionless imports and one JSON
// import, so two small module hooks map `./x` to `./x.ts` and load `.json` as JSON before the engine is imported.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, next) {
    if (/^\.{1,2}\//.test(specifier) && !/\.[cm]?[jt]sx?$|\.json$/.test(specifier)) {
      try {
        return next(`${specifier}.ts`, context);
      } catch {
        // not a .ts module: resolve as written
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith(".json")) return next(url, { ...context, importAttributes: { type: "json" } });
    return next(url, context);
  },
});

const { parseEvalExport } = await import("../src/engine/eval/export");
const { scoreStudy } = await import("../src/engine/eval/score");
const { participantsCsv, ratingsCsv, scoresCsv } = await import("../src/engine/eval/csv");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const DEFAULT_OUT = path.join(REPO, "data/staging/model_eval/scores.csv");
const USAGE = "usage: npm run eval:score -- --in <export.json> [--out <scores.csv>] [--popular-m 1|3|10]";

function die(message: string, code = 2): never {
  console.error(`eval:score: ${message}`);
  process.exit(code);
}

function parseArgs(argv: readonly string[]): { input: string; out: string; popularM: 1 | 3 | 10 } {
  const base = process.env.INIT_CWD ?? process.cwd();
  let input: string | null = null;
  let out = DEFAULT_OUT;
  let popularM: 1 | 3 | 10 = 3;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--help" || flag === "-h") {
      console.log(USAGE);
      process.exit(0);
    }
    if (value === undefined) die(`${flag} needs a value\n${USAGE}`);
    if (flag === "--in") input = path.resolve(base, value);
    else if (flag === "--out") out = path.resolve(base, value);
    else if (flag === "--popular-m") {
      if (!["1", "3", "10"].includes(value)) die("--popular-m must be 1, 3 or 10 (plan §4)");
      popularM = Number(value) as 1 | 3 | 10;
    } else die(`unknown argument ${flag}\n${USAGE}`);
    i++;
  }
  if (!input) die(USAGE);
  if (!existsSync(input)) die(`export file not found: ${input}`);
  if (!out.endsWith(".csv")) die("--out must end in .csv");
  return { input, out, popularM };
}

function git(args: readonly string[]): { status: number | null; stdout: string } {
  const r = spawnSync("git", ["-C", REPO, ...args], { encoding: "utf8" });
  return { status: r.status, stdout: (r.stdout ?? "").trim() };
}

/** Refuse a path inside the repo that git would track: outputs hold study answers. */
function assertIgnored(file: string): void {
  const rel = path.relative(REPO, file);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return; // outside the repo
  if (git(["check-ignore", "-q", "--no-index", rel]).status !== 0) {
    die(`${rel} is inside the repo and not git-ignored; write under data/staging/ or outside the repo`);
  }
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const args = parseArgs(process.argv.slice(2));
const stem = args.out.slice(0, -".csv".length);
const files = {
  scores: args.out,
  participants: `${stem}.participants.csv`,
  ratings: `${stem}.ratings.csv`,
  meta: `${stem}.meta.json`,
};
for (const f of Object.values(files)) assertIgnored(f);

const rawText = readFileSync(args.input, "utf8");
let raw: unknown;
try {
  raw = JSON.parse(rawText);
} catch (e) {
  die(`export is not valid JSON: ${(e as Error).message}`);
}

let result;
try {
  result = scoreStudy(parseEvalExport(raw), { popularM: args.popularM });
} catch (e) {
  die((e as Error).message, 1);
}

mkdirSync(path.dirname(args.out), { recursive: true });
writeFileSync(files.scores, scoresCsv(result.scores));
writeFileSync(files.participants, participantsCsv(result.participants));
writeFileSync(files.ratings, ratingsCsv(result.ratings));
const engineConfigJson = JSON.stringify((raw as { engine_config?: { config?: unknown } }).engine_config?.config);
writeFileSync(
  files.meta,
  `${JSON.stringify(
    {
      tool: "eval-score (#99)",
      written_at: new Date().toISOString(),
      git_commit: git(["rev-parse", "HEAD"]).stdout || null,
      export_sha256: sha256(rawText),
      engine_version: result.summary.engineVersion,
      engine_config_sha256: sha256(engineConfigJson),
      popular_m: result.summary.popularM,
      counts: result.summary,
      files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, path.basename(v)])),
    },
    null,
    1,
  )}\n`,
);

const s = result.summary;
console.log(
  `eval:score: ${s.scoredRaters} raters scored (${s.testSessions} test sessions skipped), ${s.ratedDishes} rated dishes, ` +
    `${result.scores.length} score rows; engine ${s.engineVersion}; popular m = ${s.popularM}`,
);
for (const f of Object.values(files)) console.log(`  ${f}`);
