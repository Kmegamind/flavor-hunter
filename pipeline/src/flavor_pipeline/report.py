"""Reports of a pipeline run.

Run report (#58, AC-11-02, AC-11-03): `write_run_report` writes run_report.json/.md into the staging folder with the
catalog path + sha256, each source's manifest.json, the sha256 of every staging CSV and mart export, and one
fingerprint over those hashes (two runs on the same inputs give the same fingerprint). `export_marts` writes every
relation in the `marts` schema as CSV with rows in a fixed order, so the exports can be compared byte for byte.

Data-quality report of the database layer (#26, AC-11-10, AC-11-12): renders the `marts.dq_summary` mart.

Sections: "Dietary coverage" (per rule the share of each status for mains, with the `unknown` share in bold,
and the `unknown` share per meal role), "Warnings (do not block)" (the warn checks with their failing items) and
"Row counts" (rows per model now and in the previous run, flagging changes over 10 %) and "Popularity coverage"
(#259: dishes per pop_source value and dishes with pop_home_CN).

Run after `dbt build`:  uv run --project pipeline python -m flavor_pipeline.report
Writes dq_summary.md and dq_summary.json next to the staging report (data/staging/ by default).
"""

import argparse
import hashlib
import json
import sys
from pathlib import Path
from typing import TYPE_CHECKING, Any

from flavor_pipeline.io import atomic_write_bytes, atomic_write_text, read_manifest, sha256_file, utc_now, write_json

if TYPE_CHECKING:
    from flavor_pipeline.config import Config

STATUSES = ("not_compatible", "variant_only", "unknown", "omit_on_request", "compatible")
STATUS_LABELS = ("Not compatible", "Variant only", "Unknown", "Omit on request", "Compatible")
RULE_ORDER = ("vegetarian", "vegan", "gluten_free", "dairy_free", "peanut_free", "tree_nut_free", "sesame_free",
              "fish_free", "pork_free", "halal", "shellfish_free", "egg_free", "soy_free")
ROLE_ORDER = ("main", "small plate", "snack", "side", "dessert", "seasonal")
# Every warn check in dq_summary (AC-11-10), in report order; tests/warn/ has one warn-severity test per name.
WARN_CHECKS = ("chili_ingredient_heat_0", "sichuan_pepper_drives_chili_heat", "grammar_driver_value_0",
               "value_off_grid", "country_conflict", "course_conflict", "near_duplicate", "dish_without_country",
               "row_count_drift")
POP_SOURCES = ("wikimedia", "wikimedia_parent_x0.8", "none")  # report order of popularity_coverage (#259)
DRIFT_LIMIT = 0.10
MAX_ITEMS = 100  # failing items listed per check in the details section
N_EXAMPLES = 5

COLUMNS = ("summary_key", "section", "check_name", "rule", "meal_role", "status", "n", "n_total", "share",
           "is_highlight", "previous_n", "failing_items", "description")


def load_dq_summary(url: str) -> list[dict[str, Any]]:
    """All rows of marts.dq_summary, in a stable order."""
    import psycopg

    with psycopg.connect(url) as c:
        cur = c.execute(f"select {', '.join(COLUMNS)} from marts.dq_summary "  # noqa: S608  fixed column list
                        "order by section, summary_key collate \"C\"")
        return [dict(zip(COLUMNS, r, strict=True)) for r in cur.fetchall()]


def _order(values: set[str], known: tuple[str, ...]) -> list[str]:
    return [v for v in known if v in values] + sorted(values - set(known))


def _pct(x: float | None) -> str:
    return "" if x is None else f"{x * 100:.1f}%"


def _cell(s: Any) -> str:
    return str(s).replace("|", "\\|").replace("\n", " ")


def _coverage(rows: list[dict[str, Any]]) -> list[str]:
    cov = {(r["rule"], r["meal_role"], r["status"]): r for r in rows if r["section"] == "dietary_coverage"}
    rules = _order({k[0] for k in cov}, RULE_ORDER)
    roles = _order({k[1] for k in cov}, ROLE_ORDER)
    out = ["## Dietary coverage", "",
           "Share of dishes per dietary status. `unknown` is never treated as compatible: those dishes are hidden "
           "from anyone following the rule, so the **bold** unknown share for mains is how much of the menu "
           "that person loses.", ""]
    if not cov:
        return [*out, "No coverage rows (dq_summary is empty).", ""]
    if "main" in roles:
        n_mains = next(r["n_total"] for k, r in cov.items() if k[1] == "main")
        out += [f"### Mains (n = {n_mains:,})", "",
                "| Rule | Mains | " + " | ".join(STATUS_LABELS) + " |",
                "|---|---:|" + "---:|" * len(STATUSES)]
        for rule in rules:
            cells = []
            for s in STATUSES:
                r = cov.get((rule, "main", s))
                txt = _pct(r["share"]) if r else ""
                cells.append(f"**{txt}**" if r and r["is_highlight"] else txt)
            out.append(f"| {rule} | {n_mains:,} | " + " | ".join(cells) + " |")
        out.append("")
    out += ["### Unknown share by meal role", "",
            "| Rule | " + " | ".join(roles) + " |", "|---|" + "---:|" * len(roles)]
    for rule in rules:
        cells = []
        for role in roles:
            r = cov.get((rule, role, "unknown"))
            if r is None:
                cells.append("")
                continue
            txt = f"{_pct(r['share'])}"
            cells.append(f"{f'**{txt}**' if r['is_highlight'] else txt} ({r['n']:,} of {r['n_total']:,})")
        out.append(f"| {rule} | " + " | ".join(cells) + " |")
    return [*out, ""]


def _warnings(rows: list[dict[str, Any]]) -> list[str]:
    warn = {r["check_name"]: r for r in rows if r["section"] == "warn_check"}
    names = _order(set(warn), WARN_CHECKS)
    out = ["## Warnings (do not block)", "",
           "Warn-severity checks (AC-11-10): listed here and in `dq_summary`, never stop the build or the load.", "",
           "| Check | Failing | What it looks for | Examples |", "|---|---:|---|---|"]
    for name in names:
        r = warn[name]
        ex = "; ".join(_cell(i) for i in r["failing_items"][:N_EXAMPLES])
        out.append(f"| {name} | {r['n']:,} | {_cell(r['description'] or '')} | {ex} |")
    details = [n for n in names if warn[n]["failing_items"]]
    if details:
        out += ["", "### Failing items", ""]
        for name in details:
            items = warn[name]["failing_items"]
            out += [f"**{name}** ({len(items):,})", ""]
            out += [f"- {i}" for i in items[:MAX_ITEMS]]
            if len(items) > MAX_ITEMS:
                out.append(f"- … and {len(items) - MAX_ITEMS:,} more (see marts.dq_summary)")
            out.append("")
    return [*out, ""] if not details else out


def _row_counts(rows: list[dict[str, Any]]) -> list[str]:
    counts = sorted((r for r in rows if r["section"] == "row_count"), key=lambda r: r["check_name"])
    out = ["## Row counts", "",
           f"Rows per model now and in the previous run; a change over {DRIFT_LIMIT:.0%} is the warning "
           "row_count_drift.", "",
           "| Model | Rows | Previous | Change | Flag |", "|---|---:|---:|---:|---|"]
    for r in counts:
        prev, change = r["previous_n"], r["share"]
        flag = ""
        if prev is not None and ((change is not None and abs(change) > DRIFT_LIMIT) or (prev == 0 and r["n"] > 0)):
            flag = "over 10 %"
        chg = "" if change is None else f"{change * 100:+.1f}%"
        out.append(f"| {r['check_name']} | {r['n']:,} | {'' if prev is None else f'{prev:,}'} | {chg} | {flag} |")
    return [*out, ""]


def _popularity(rows: list[dict[str, Any]]) -> list[str]:
    """#259: dishes per pop_source value and dishes with pop_home_CN (dq_summary section popularity_coverage)."""
    pop = {r["check_name"]: r for r in rows if r["section"] == "popularity_coverage"}
    if not pop:
        return []
    out = ["## Popularity coverage", "",
           "Dishes per popularity source (`none` = no data, ranked with pop_global 0.05) and dishes of China with a "
           "home score (pop_home_CN).", "",
           "| Field | Dishes | Of | Share |", "|---|---:|---:|---:|"]
    keys = _order(set(pop), (*(f"pop_source:{s}" for s in POP_SOURCES), "pop_home_cn"))
    for k in keys:
        r = pop[k]
        out.append(f"| {_cell(k)} | {r['n']:,} | {r['n_total']:,} | {_pct(r['share'])} |")
    return [*out, ""]


def _native_names(rows: list[dict[str, Any]]) -> list[str]:
    """#365 (AC-11-62, AC-11-63): native names passed / published as aliases per source, the failing (country,
    language) pairs, dishes that lost every native name, dishes with a rank-1 name, native_name_none dishes and the
    corrections applied / skipped (dq_summary section native_names; counts only)."""
    nn = {r["check_name"]: r for r in rows if r["section"] == "native_names"}
    if not nn:
        return []
    out = ["## Native names", "",
           "Native-name language rule (AC-11-62) and hand corrections (AC-11-63): names that pass are published as "
           "native names, the rest as search aliases.", "",
           "| Check | Count |", "|---|---:|"]
    fixed = ("label:passed", "label:alias", "altlabel:passed", "altlabel:alias", "draft:passed", "draft:alias",
             "dishes_lost_native", "dishes_with_native", "native_name_none", "corrections:applied",
             "corrections:skipped")
    pairs = sorted((k for k in nn if k.startswith("failed_pair:")), key=lambda k: (-nn[k]["n"], k))
    for k in [*_order({k for k in nn if not k.startswith("failed_pair:")}, fixed), *pairs]:
        out.append(f"| {_cell(k)} | {nn[k]['n']:,} |")
    return [*out, ""]


def render_dq_markdown(rows: list[dict[str, Any]], run_label: str) -> str:
    out = [f"# Data-quality summary · {run_label}", "",
           "From `marts.dq_summary`, built by `dbt build`. The staging report (rows in and out per step) is "
           "dq_report.md.", ""]
    out += _coverage(rows) + _warnings(rows) + _row_counts(rows) + _popularity(rows) + _native_names(rows)
    return "\n".join(out).rstrip("\n") + "\n"


def write_dq_report(url: str, out_dir: Path) -> Path:
    """Read dq_summary and write dq_summary.md + dq_summary.json into out_dir. Returns the Markdown path."""
    rows = load_dq_summary(url)
    generated = utc_now()
    out_dir.mkdir(parents=True, exist_ok=True)
    md = out_dir / "dq_summary.md"
    atomic_write_text(md, render_dq_markdown(rows, run_label=f"generated {generated}"))
    write_json(out_dir / "dq_summary.json", {"generated_at": generated, "rows": rows})
    return md


# ---------------------------------------------------------------- mart exports + run report (#58)

MARTS_SCHEMA = "marts"
MART_EXPORT_DIR = "marts"  # inside the staging folder
SOURCES = ("worldcuisines", "wikidata")
# Session settings that change how values are printed; pinned so the exports do not depend on server defaults.
EXPORT_SESSION = ("set datestyle = 'ISO, YMD'", "set timezone = 'UTC'", "set intervalstyle = 'postgres'",
                  "set extra_float_digits = 1", "set bytea_output = 'hex'")


def export_marts(url: str, out_dir: Path) -> dict[str, dict[str, Any]]:
    """Write every table and view in the marts schema to out_dir/<name>.csv (header, then rows sorted by their whole
    text in byte order). CSVs of marts that no longer exist are removed. Returns {name: {rows, sha256}}."""
    import psycopg
    from psycopg import sql

    out_dir.mkdir(parents=True, exist_ok=True)
    result: dict[str, dict[str, Any]] = {}
    with psycopg.connect(url) as c:
        for stmt in EXPORT_SESSION:
            c.execute(stmt)
        names = [r[0] for r in c.execute(
            "select table_name from information_schema.tables where table_schema = %s "
            "order by table_name collate \"C\"", (MARTS_SCHEMA,)).fetchall()]
        for name in names:
            rel = sql.Identifier(MARTS_SCHEMA, name)
            count = c.execute(sql.SQL("select count(*) from {}").format(rel)).fetchone()
            q = sql.SQL("copy (select * from {} as t order by t::text collate \"C\") "
                        "to stdout with (format csv, header)").format(rel)
            buf = bytearray()
            with c.cursor().copy(q) as cp:
                for chunk in cp:
                    buf += chunk
            path = out_dir / f"{name}.csv"
            atomic_write_bytes(path, bytes(buf))
            result[name] = {"rows": count[0] if count else 0, "sha256": sha256_file(path)}
    for old in out_dir.glob("*.csv"):
        if old.stem not in result:
            old.unlink()
    return result


def outputs_fingerprint(staging: dict[str, dict[str, Any]], marts: dict[str, dict[str, Any]] | None) -> str:
    """sha256 over the output hashes only (no paths, no times): equal fingerprints = byte-identical outputs."""
    key = {"staging": {k: v["sha256"] for k, v in sorted(staging.items())},
           "marts": {k: v["sha256"] for k, v in sorted((marts or {}).items())}}
    return hashlib.sha256(json.dumps(key, sort_keys=True).encode("utf-8")).hexdigest()


def retired_popularity_ids(database_url: str) -> list[str] | None:
    """#355 (AC-11-60): the dish ids whose popularity rows staging dropped because a relabel correction retires them
    (staging.stg_popularity__retired), sorted; None when that model is not built (the run stopped before it)."""
    import psycopg

    with psycopg.connect(database_url) as conn:
        if conn.execute("select to_regclass('staging.stg_popularity__retired')").fetchone()[0] is None:  # type: ignore[index]
            return None
        return [r[0] for r in conn.execute("select dish_id from staging.stg_popularity__retired order by dish_id")]


def _composition_waiting(database_url: str, cfg: "Config") -> dict[str, int] | None:
    """#335 (AC-11-77): the removal and flagged dishes waiting for a per-dish review and how many are not on the
    current sheet (counts only); None before the draft models exist or when the models cannot be read."""
    import psycopg

    from flavor_pipeline import composition_draft

    try:
        with psycopg.connect(database_url) as conn:
            return composition_draft.waiting_counts(conn, cfg.external_dir / composition_draft.DRAFT_DIR)
    except psycopg.Error:
        return None


def build_run_report(cfg: "Config", *, marts: dict[str, dict[str, Any]] | None = None,
                     dbt_build_exit_code: int | None = None,
                     published: dict[str, int] | None = None,
                     database_url: str | None = None) -> dict[str, Any]:
    """Assemble the run report from what is on disk (the staging report dq_report.json, the source manifests, the
    staging CSVs) plus the database results passed in (None when the run stopped before the database). After a
    publish (`published` and `database_url` given) it adds the AC-11-56 switch counts of the published catalog
    (#264): dishes switched to catalog, dishes still relabel_pending, per rule the switched dishes visible. With
    `database_url` it also lists the popularity rows dropped for retired dish ids (#355, `retired_popularity`) and
    the per-dish reviews waiting of AC-11-77 (#335, `composition_waiting`)."""
    from flavor_pipeline.run import OUT

    composition_switch = None
    if published and database_url:
        from flavor_pipeline.publish import switch_summary

        composition_switch = switch_summary(database_url)
    retired_popularity = retired_popularity_ids(database_url) if database_url else None
    composition_waiting = _composition_waiting(database_url, cfg) if database_url else None

    dq_path = cfg.staging_dir / "dq_report.json"
    if not dq_path.exists():
        raise FileNotFoundError(f"{dq_path} missing: build staging first (`flavor-pipeline stage`)")
    dq = json.loads(dq_path.read_text(encoding="utf-8"))
    staging = {}
    for f in OUT.values():
        p = cfg.staging_dir / f
        staging[f] = {"rows": dq["outputs"].get(f), "sha256": sha256_file(p) if p.exists() else None}
    # #436 (AC-11-110 Unrecordable `wrong`): the Claude label gate's count and reason lines (None: the gate did not run)
    claude_gate = next((s.get("notes") or {} for s in dq.get("steps", []) if s.get("step") == "claude_label_gate"),
                       None)
    return {
        "run_id": dq["run_id"], "started_at": dq["started_at"], "finished_at": utc_now(),
        "catalog": {"csv": dq["inputs"].get("catalog_csv"),
                    "countries_json": dq["inputs"].get("catalog_countries_json")},
        "sources": {name: read_manifest(cfg.external_dir / name) for name in SOURCES},
        "fetch_failures": dq.get("fetch_failures", []),
        "staging": staging,
        "marts": marts,
        "dbt_build_exit_code": dbt_build_exit_code,
        "published": published,
        "composition_switch": composition_switch,
        "composition_waiting": composition_waiting,
        "retired_popularity": retired_popularity,
        "claude_label_gate": None if claude_gate is None else {
            "status": claude_gate.get("status"),
            "unrecordable_wrong_rows": len(claude_gate.get("unrecordable") or []),
            "unrecordable": list(claude_gate.get("unrecordable") or [])},
        "outputs_sha256": outputs_fingerprint(staging, marts),
    }


def _hash_table(title: str, files: dict[str, dict[str, Any]]) -> list[str]:
    out = [f"## {title}", "", "| File | Rows | sha256 |", "|---|---:|---|"]
    for name, m in files.items():
        rows = "" if m["rows"] is None else f"{m['rows']:,}"
        out.append(f"| {name} | {rows} | `{m['sha256']}` |")
    return [*out, ""]


def _retired_popularity_line(ids: list[str]) -> str:
    return (f"Popularity rows dropped for dish ids a relabel correction retires (staging.stg_popularity__retired): "
            f"{len(ids)}{' (' + ', '.join(ids) + ')' if ids else ''}")


def render_run_report_markdown(rep: dict[str, Any]) -> str:
    out = [f"# Run report · run {rep['run_id']}", "",
           f"Started {rep['started_at']} · finished {rep['finished_at']}", "",
           f"Outputs fingerprint: `{rep['outputs_sha256']}` (sha256 over the staging and mart hashes; two runs on "
           "the same inputs give the same value)", "", "## Catalog", ""]
    for key, label in (("csv", "Catalog CSV"), ("countries_json", "Catalog country codes")):
        m = rep["catalog"][key] or {}
        rows = f" · {m['rows']:,} rows" if m.get("rows") is not None else ""
        out.append(f"- **{label}**: `{m.get('path')}` ({m.get('origin')}{rows}) · sha256 `{m.get('sha256')}`")
    out += ["", "## Sources", ""]
    for name, m in rep["sources"].items():
        out += [f"### {name}", ""]
        if m is None:
            out += ["Its folder has no manifest.json: the raw files were not fetched by the pipeline.", ""]
            continue
        out += [f"- URL: {m.get('source_url')}", f"- Licence: {m.get('licence')}",
                f"- Manifest written: {m.get('manifest_written_at')}", "",
                "| File | Rows | sha256 | Fetched | Origin |", "|---|---:|---|---|---|"]
        for f in m.get("files", []):
            rows = "" if f.get("rows") is None else f"{f['rows']:,}"
            out.append(f"| {f['name']} | {rows} | `{f['sha256']}` | {f.get('fetched_at')} | {f.get('origin')} |")
        out.append("")
    if rep["fetch_failures"]:
        out += ["## Fetch failures", "", "| Source | Group | Fallback |", "|---|---|---|"]
        out += [f"| {f['source']} | {f['group']} | {f['fallback']} |" for f in rep["fetch_failures"]]
        out.append("")
    out += _hash_table("Staging outputs", rep["staging"])
    if rep["marts"] is None:
        out += ["## Mart exports", "", "Not built in this run (it stopped before the database).", ""]
    else:
        out += _hash_table(f"Mart exports ({MART_EXPORT_DIR}/)", rep["marts"])
    cg = rep.get("claude_label_gate")
    if cg is not None:  # #436 (AC-11-110 Unrecordable `wrong`): the count (also 0) and one line per row, no dish name
        from flavor_pipeline.label.claude import unrecordable_lines

        out += ["## Claude dietary label gate (AC-11-110)", "", f"- Gate status: {cg.get('status')}",
                *(f"- {line}" for line in unrecordable_lines(cg)), ""]
    out += ["## Database", "", f"- dbt build exit code: {rep['dbt_build_exit_code']}"]
    if rep["published"]:
        out.append(f"- Published: {len(rep['published'])} app tables, {sum(rep['published'].values()):,} rows")
    else:
        out.append("- Published: no")
    rp = rep.get("retired_popularity")
    if rp is not None:  # #355 (AC-11-60)
        out.append(f"- {_retired_popularity_line(rp)}")
    sw = rep.get("composition_switch")
    if sw is not None:  # #264 (AC-11-56 Report): counts only, never dish rows
        out += ["", "## Draft composition switch (AC-11-56)", "",
                f"- Dishes switched from relabel_pending to catalog: {sw['switched']:,}",
                f"- Dishes still relabel_pending (hidden from every user): {sw['pending']:,}"]
        if sw.get("flagged") is not None:
            out.append(f"- Of them, flagged by the label-composition check (switch only by a per-dish owner ok): "
                       f"{sw['flagged']:,}")
        out += ["",
                "Switched dishes visible to a user with only this rule:", "",
                "| Rule | Visible |", "|---|---:|"]
        out += [f"| {r} | {n:,} |" for r, n in sw["visible"].items()]
    cw = rep.get("composition_waiting")
    if cw is not None:  # #335 (AC-11-77, AC-11-56 Report): counts only, never dish rows
        from flavor_pipeline.composition_draft import waiting_lines

        out += ["", "## Draft composition: per-dish reviews waiting (AC-11-77)", "",
                *(f"- {line}" for line in waiting_lines(cw))]
        if cw.get("name_held") is not None:  # #412 (AC-11-106 Counts): 0 is printed
            out.append(f"- Name-held dishes still relabel_pending (AC-11-106; switch only by a per-dish owner ok): "
                       f"{cw['name_held']:,}")
    return "\n".join(out) + "\n"


def write_run_report(cfg: "Config", **results: Any) -> Path:
    """Write run_report.json + run_report.md into the staging folder (and a copy under reports/). Returns the .md
    path. Keyword arguments are the database results taken by `build_run_report`."""
    rep = build_run_report(cfg, **results)
    md = render_run_report_markdown(rep)
    if rep.get("retired_popularity") is not None:  # #355: also in the run output
        print(_retired_popularity_line(rep["retired_popularity"]))
    s = cfg.staging_dir
    write_json(s / "run_report.json", rep)
    atomic_write_text(s / "run_report.md", md)
    write_json(s / "reports" / f"run_{rep['run_id']}.json", rep)
    atomic_write_text(s / "reports" / f"run_{rep['run_id']}.md", md)
    return s / "run_report.md"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m flavor_pipeline.report", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--database-url", help="Postgres URL (default: env DATABASE_URL, then the repo's .env)")
    ap.add_argument("--out-dir", help="where to write the report (default: the staging folder)")
    args = ap.parse_args(argv)
    from flavor_pipeline.config import load_config
    from flavor_pipeline.database import resolve_database_url

    try:
        url = resolve_database_url(args.database_url)
    except LookupError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    out = Path(args.out_dir) if args.out_dir else load_config().staging_dir
    md = write_dq_report(url, out)
    print(md.read_text(encoding="utf-8"))
    print(f"report written to {md}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
