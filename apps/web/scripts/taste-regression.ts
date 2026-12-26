// `npm run eval:regression -- --labels <labels.json> --catalog <catalog.json> [--show-remapped]` (#246, #280,
// AC-12-21, AC-12-31).
//
// Runs the three taste-model regression checks (src/engine/eval/regression.ts) on the owner's private labels and
// prints PASS / FAIL, ranks and the count of labels that sat on a version that is not shown. By default it never
// prints a labelled dish id. `--show-remapped` (local console only: never in CI logs, never redirected into a
// committed file) adds one `<labelled> -> <shown>` line per remapped or duplicate label: catalog dish ids only,
// never a label value or owner text. Local only: not part of `npm test`, not in any CI workflow (CI runs the same
// checks on the synthetic fixture in src/engine/eval/regression.test.ts).
//
// The catalog file comes from `flavor-pipeline export-regression-catalog` (public.dishes + dish_dietary and the
// owner's private benchmark file, checked against its sha256).
//
// Both files must be outside the repo or git-ignored (data/staging/ is); the runner refuses any other path before it
// reads the file (shared guard, ./repo-guard). No network, no database, no API calls.
//
// Labels file (private):
//   { "format": "flavor-hunter-regression-labels/1",
//     "homes": ["<country>", ...],                       the user's home countries
//     "rules": { "dietary": [...], "heat": ..., "numbing": ..., "skipTerms": [...], "notForMe": [...] },   UserRules
//     "events": [ TasteEvent, ... ],                     the training answers, oldest first
//     "labels": { "<version_id>": "crave" | "would_order" | "wouldnt_order", ... } }   held-out labels
// Catalog file (keep it out of git too):
//   { "format": "flavor-hunter-regression-catalog/1",
//     "rows": [ { ...TodayRow fields (src/engine/today/slots.ts), "eligibility": Dish (src/engine/types.ts) }, ... ],
//     "benchmarks": { "<version_id>": { "<slot>": ["<value>", ...], ... }, ... } }   recorded layer-3 slot values
// A row with no `eligibility` object is never eligible (fail closed).
//
// Node runs this file directly (built-in type stripping); the module hooks below are the ones eval-score.ts uses.
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";

registerHooks({
  resolve(specifier, context, next) {
    if (/^\.{1,2}\//.test(specifier) && !/\.[cm]?[jt]sx?$|\.json$/.test(specifier)) {
      // `./x` -> `./x.ts`, then a folder `./x` -> `./x/index.ts` (the taste engine is imported as a folder).
      for (const candidate of [`${specifier}.ts`, `${specifier}/index.ts`]) {
        try {
          return next(candidate, context);
        } catch {
          // not this file: try the next form, then resolve as written
        }
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith(".json")) return next(url, { ...context, importAttributes: { type: "json" } });
    return next(url, context);
  },
});

const { notIgnoredMessage } = await import("./repo-guard");

type RegressionInput = import("../src/engine/eval/regression").RegressionInput;
type TodayRow = import("../src/engine/today/slots").TodayRow;
type Dish = import("../src/engine/types").Dish;
type UserRules = import("../src/engine/types").UserRules;

const USAGE = "usage: npm run eval:regression -- --labels <labels.json> --catalog <catalog.json> [--show-remapped]";
const LABELS_FORMAT = "flavor-hunter-regression-labels/1";
const CATALOG_FORMAT = "flavor-hunter-regression-catalog/1";
const LABEL_VALUES = new Set(["crave", "would_order", "wouldnt_order"]);

function die(message: string, code = 2): never {
  console.error(`eval:regression: ${message}`);
  process.exit(code);
}

function parseArgs(argv: readonly string[]): { labels: string; catalog: string; showRemapped: boolean } {
  const base = process.env.INIT_CWD ?? process.cwd();
  let labels: string | null = null;
  let catalog: string | null = null;
  let showRemapped = false;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--help" || flag === "-h") {
      console.error(USAGE);
      process.exit(0);
    }
    if (flag === "--show-remapped") {
      showRemapped = true;
      continue;
    }
    if (value === undefined) die(`${flag} needs a value\n${USAGE}`);
    if (flag === "--labels") labels = path.resolve(base, value);
    else if (flag === "--catalog") catalog = path.resolve(base, value);
    else die(`unknown argument ${flag}\n${USAGE}`);
    i++;
  }
  if (!labels || !catalog) die(USAGE);
  return { labels, catalog, showRemapped };
}

/** Read a JSON file; errors name the file, never its content. */
function readJson(file: string, what: string): Record<string, unknown> {
  if (!existsSync(file)) die(`${what} file not found: ${file}`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    die(`${what} file is not valid JSON: ${file}`);
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) die(`${what} file is not a JSON object: ${file}`);
  return raw as Record<string, unknown>;
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

const args = parseArgs(process.argv.slice(2));
// The guard runs on both paths before either file is read.
for (const f of [args.labels, args.catalog]) {
  const refusal = notIgnoredMessage(f);
  if (refusal !== null) die(refusal);
}

const labelsFile = readJson(args.labels, "labels");
const catalogFile = readJson(args.catalog, "catalog");

// The engine loads only after the guard and the file checks.
const { formatRegressionReport, runRegressionChecks } = await import("../src/engine/eval/regression");
const { eligible } = await import("../src/engine/eligibility/eligibility");

if (labelsFile.format !== LABELS_FORMAT) die(`labels file: format must be "${LABELS_FORMAT}"`);
if (catalogFile.format !== CATALOG_FORMAT) die(`catalog file: format must be "${CATALOG_FORMAT}"`);
if (!Array.isArray(labelsFile.homes)) die("labels file: homes must be an array");
if (!isObject(labelsFile.rules) || !Array.isArray(labelsFile.rules.dietary)) die("labels file: rules must be a UserRules object");
if (!Array.isArray(labelsFile.events)) die("labels file: events must be an array");
if (!isObject(labelsFile.labels)) die("labels file: labels must be an object");
const badLabels = Object.values(labelsFile.labels).filter((v) => typeof v !== "string" || !LABEL_VALUES.has(v)).length;
if (badLabels > 0) die(`labels file: ${badLabels} label(s) are not crave, would_order or wouldnt_order`);
if (!Array.isArray(catalogFile.rows)) die("catalog file: rows must be an array");
if (!isObject(catalogFile.benchmarks)) die("catalog file: benchmarks must be an object");

type CatalogRow = TodayRow & { readonly eligibility?: Dish };
const catalog = new Map<string, CatalogRow>();
for (const row of catalogFile.rows as CatalogRow[]) {
  if (!isObject(row) || typeof row.version_id !== "string") die("catalog file: every row needs a version_id");
  if (catalog.has(row.version_id)) die("catalog file: two rows share a version_id");
  // JSON has no Infinity: an unknown make time (null) reads as not cookable, as the app's engineRowOf does.
  catalog.set(row.version_id, { ...row, make_time_min: row.make_time_min ?? Number.POSITIVE_INFINITY });
}

const rules = labelsFile.rules as unknown as UserRules;
const input: RegressionInput = {
  catalog,
  // The shared eligibility function (07); a row without its eligibility dish is hidden (fail closed).
  isEligible: (row) => {
    const dish = (row as CatalogRow).eligibility;
    return dish !== undefined && eligible(dish, rules).ok;
  },
  homes: labelsFile.homes as string[],
  events: labelsFile.events as RegressionInput["events"],
  labels: labelsFile.labels as RegressionInput["labels"],
  benchmarks: catalogFile.benchmarks as RegressionInput["benchmarks"],
};

let result;
try {
  result = runRegressionChecks(input);
} catch (e) {
  // Engine errors can name a dish id (e.g. an event on an unknown version): print the kind, not the message.
  die(`the checks stopped with an engine error (${(e as Error).name}); check the events and the catalog`, 1);
}

process.stdout.write(formatRegressionReport(result, Object.keys(input.benchmarks), { showRemapped: args.showRemapped }));
process.exit(result.pass ? 0 : 1);
