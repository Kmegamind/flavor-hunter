"""Data-quality report of the database layer (#26, AC-11-10, AC-11-12): renders the `marts.dq_summary` mart.

Sections: "Dietary coverage" (per rule the share of each status for mains, with the `unknown` share in bold,
and the `unknown` share per meal role), "Warnings (do not block)" (the warn checks with their failing items) and
"Row counts" (rows per model now and in the previous run, flagging changes over 10 %).

Run after `dbt build`:  uv run --project pipeline python -m flavor_pipeline.report
Writes dq_summary.md and dq_summary.json next to the staging report (data/staging/ by default).
"""

import argparse
import sys
from pathlib import Path
from typing import Any

from flavor_pipeline.io import atomic_write_text, utc_now, write_json

STATUSES = ("not_compatible", "variant_only", "unknown", "omit_on_request", "compatible")
STATUS_LABELS = ("Not compatible", "Variant only", "Unknown", "Omit on request", "Compatible")
RULE_ORDER = ("vegetarian", "vegan", "gluten_free", "dairy_free", "peanut_free", "tree_nut_free", "sesame_free",
              "fish_free", "pork_free", "halal", "shellfish_free", "egg_free", "soy_free")
ROLE_ORDER = ("main", "small plate", "snack", "side", "dessert", "seasonal")
# Every warn check in dq_summary (AC-11-10), in report order; tests/warn/ has one warn-severity test per name.
WARN_CHECKS = ("chili_ingredient_heat_0", "sichuan_pepper_drives_chili_heat", "grammar_driver_value_0",
               "value_off_grid", "country_conflict", "course_conflict", "near_duplicate", "dish_without_country",
               "row_count_drift")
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


def render_dq_markdown(rows: list[dict[str, Any]], run_label: str) -> str:
    out = [f"# Data-quality summary · {run_label}", "",
           "From `marts.dq_summary`, built by `dbt build`. The staging report (rows in and out per step) is "
           "dq_report.md.", ""]
    out += _coverage(rows) + _warnings(rows) + _row_counts(rows)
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
