"""Gated publish (issue #28, AC-11-08): copy the dbt marts into the app catalog tables in one transaction.

The app tables (supabase/migrations/20261218140000_app_catalog_tables.sql) have the marts' columns in the same
order, so each one is replaced with `delete` + `insert ... select * from marts.<mart>`. Rules:

1. Nothing is written unless the error-severity dbt tests passed (`gates_exit_code` 0, from the `dbt build` or
   `dbt test` that just ran on this database). `flavor-pipeline publish` runs those tests itself first.
2. One transaction: every table is replaced, foreign keys are checked, and each app table must then hold exactly
   as many rows as its mart. Any error rolls everything back, so the app keeps the previous catalog.
3. Refused when a table outside the catalog has a foreign key to a catalog table: replacing the catalog would
   delete (or be blocked by) rows that are not ours to replace. That case needs its own design.
4. The same transaction makes data/seed/engine_config.json (#43) the active engine configuration, so the app
   never reads a catalog and a dimension list that were not published together.

`delete` (not `truncate`) keeps the old rows readable by the app while the transaction runs.
"""

import json
import logging
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import psycopg
from psycopg import sql
from psycopg.rows import dict_row

from flavor_pipeline.dbt import run_dbt, target_dir
from flavor_pipeline.engine_config import EngineConfigError, read_seed, write_engine_config
from flavor_pipeline.quality import QualityReport, Step, write_report

# app table -> mart it is copied from, in insert order (places before dishes, dishes before their child tables)
MART_OF: dict[str, str] = {
    "places": "dim_place",
    "region_priors": "region_priors",
    "dishes": "dim_dish",
    "dish_dietary": "dish_dietary",
    "dish_ingredients": "dish_ingredients",
    "dish_aliases": "dish_aliases",
    "dish_search_names": "dish_search_names",
    "dish_external_refs": "dish_external_refs",
}
# #264 (AC-11-55, AC-11-56 [safety]): the draft composition models of the relabel_pending dishes. They feed no mart,
# so they are selected by name: their error tests (statuses only unknown / not_compatible, one complete draft row per
# pending dish, draft relations only in `intermediate`) gate a standalone `publish` too.
DRAFT_MODELS: tuple[str, ...] = ("int_composition_draft", "int_dish_ingredients_draft", "int_dietary_derived_draft",
                                  "int_draft_relations_outside_intermediate")
# the published marts, everything upstream of them, the draft models and every test on those models: the gates for
# `publish`
GATE_SELECT: tuple[str, ...] = ("--select", *(f"+{m}" for m in (*MART_OF.values(), *DRAFT_MODELS)),
                                "--indirect-selection", "cautious")
_LOCK_KEY = "flavor-pipeline publish"
log = logging.getLogger(__name__)


class PublishError(RuntimeError):
    pass


GUARD_TEST = "norm_guard_free"  # AC-11-103 Guard: the dbt generic test whose failing rows the report names


def guard_failures(url: str) -> list[dict[str, Any]]:
    """AC-11-103 Guard (#418, coordinator 2026-12-30): after a dbt run on `url`, the failing rows of every
    `norm_guard_free` test that failed in it ({dish_id, field, code_point, position}, sorted), read by running the
    SQL dbt compiled for that test (run_results.json of this process's dbt target). Empty when none failed."""
    path = target_dir() / "run_results.json"
    if not path.exists():
        return []
    results = json.loads(path.read_text(encoding="utf-8"))["results"]
    failed = [r for r in results if r["unique_id"].startswith(f"test.flavor_hunter.{GUARD_TEST}_")
              and r["status"] == "fail" and r.get("compiled_code")]
    out: list[dict[str, Any]] = []
    with psycopg.connect(url, row_factory=dict_row) as conn:
        for r in failed:
            out += [{k: row[k] for k in ("dish_id", "field", "code_point", "position")}
                    for row in conn.execute(r["compiled_code"]).fetchall()]
    return sorted(out, key=lambda f: (str(f["dish_id"]), f["field"], f["position"] or 0))


def record_guard_failures(staging_dir: Path, failures: list[dict[str, Any]]) -> Path:
    """Add the step `norm_guard_free` (notes.failures) to the data-quality report dq_report.json in `staging_dir`
    (the staging run's report when there is one, replacing an earlier `norm_guard_free` step; otherwise a new
    report). Returns the JSON path."""
    path = staging_dir / "dq_report.json"
    now = datetime.now(UTC).replace(microsecond=0)
    if path.exists():
        report = QualityReport.from_dict(json.loads(path.read_text(encoding="utf-8")))
        report.steps = [s for s in report.steps if s.step != GUARD_TEST]
    else:
        report = QualityReport(run_id=now.strftime("%Y%m%dT%H%M%SZ"), started_at=now.isoformat(),
                               finished_at=now.isoformat())
    report.add(Step(source="publish", step=GUARD_TEST, rows_in=len(failures), rows_out=len(failures),
                    notes={"status": "refused", "failures": failures}))
    staging_dir.mkdir(parents=True, exist_ok=True)
    (staging_dir / "reports").mkdir(parents=True, exist_ok=True)
    write_report(report, staging_dir)
    return path


def report_guard_failures(url: str, staging_dir: Path) -> Path | None:
    """After a refused gate run: write the guard's failing rows into the data-quality report (None when no guard test
    failed). A failure to read them is logged, never hides the refusal (the caller still refuses)."""
    try:
        failures = guard_failures(url)
        return record_guard_failures(staging_dir, failures) if failures else None
    except (OSError, ValueError, KeyError, psycopg.Error) as e:
        log.warning("could not write the norm_guard_free failures into the data-quality report: %s", e)
        return None


def run_gates(url: str) -> int:
    """`dbt test` on the published marts and everything upstream; exit code 0 = every error-severity test passed."""
    return run_dbt(["test", *GATE_SELECT], url)


def _columns(conn: psycopg.Connection, schema: str, table: str) -> list[tuple[str, str]]:
    return conn.execute(
        """select a.attname, format_type(a.atttypid, a.atttypmod) from pg_attribute a
            where a.attrelid = format('%%I.%%I', %s::text, %s::text)::regclass and a.attnum > 0
              and not a.attisdropped order by a.attnum""",
        (schema, table),
    ).fetchall()


def _check_ready(conn: psycopg.Connection) -> None:
    for table, mart in MART_OF.items():
        for schema, name in (("public", table), ("marts", mart)):
            if conn.execute("select to_regclass(format('%%I.%%I', %s::text, %s::text))",
                            (schema, name)).fetchone()[0] is None:
                hint = "run `flavor-pipeline dbt build`" if schema == "marts" else "run `flavor-pipeline migrate`"
                raise PublishError(f"{schema}.{name} does not exist: {hint} first")
        if _columns(conn, "public", table) != _columns(conn, "marts", mart):
            raise PublishError(f"public.{table} and marts.{mart} have different columns (names, order or types); "
                               "fix the migration or the mart so they match the contract in "
                               "pipeline/dbt/models/marts/README.md")
    refs = conn.execute(
        """select format('%%s.%%s', n.nspname, r.relname), con.conname
             from pg_constraint con
             join pg_class r on r.oid = con.conrelid
             join pg_namespace n on n.oid = r.relnamespace
            where con.contype = 'f'
              and con.confrelid = any(select format('public.%%I', t)::regclass from unnest(%s::text[]) t)
              and con.conrelid <> all(select format('public.%%I', t)::regclass from unnest(%s::text[]) t)
            order by 1, 2""",
        (list(MART_OF), list(MART_OF)),
    ).fetchall()
    if refs:
        names = ", ".join(f"{t} ({c})" for t, c in refs)
        raise PublishError(f"tables outside the catalog refer to catalog tables: {names}; replacing the catalog "
                           "would delete or block their rows, so publish refuses")


def _replace(conn: psycopg.Connection) -> dict[str, int]:
    conn.execute("select pg_advisory_xact_lock(hashtext(%s))", (_LOCK_KEY,))
    _check_ready(conn)
    conn.execute("set constraints all deferred")
    for table in reversed(MART_OF):
        conn.execute(sql.SQL("delete from public.{}").format(sql.Identifier(table)))
    for table, mart in MART_OF.items():
        conn.execute(sql.SQL("insert into public.{} select * from marts.{}").format(
            sql.Identifier(table), sql.Identifier(mart)))
    conn.execute("set constraints all immediate")  # foreign keys now, not at commit, so the error is ours
    counts: dict[str, int] = {}
    for table, mart in MART_OF.items():
        n_app, n_mart = conn.execute(
            sql.SQL("select (select count(*) from public.{}), (select count(*) from marts.{})").format(
                sql.Identifier(table), sql.Identifier(mart))).fetchone()
        if n_app != n_mart:
            raise PublishError(f"public.{table} has {n_app:,} rows after the copy but marts.{mart} has {n_mart:,}")
        counts[table] = n_app
    # The engine configuration (#43) goes live with the catalog it was written for, in this same transaction.
    write_engine_config(conn, read_seed())
    return counts


def publish(url: str, gates_exit_code: int) -> dict[str, int]:
    """Replace every app catalog table with its mart, in one transaction. Returns {app table: rows}.

    `gates_exit_code` is the exit code of the `dbt build` / `dbt test` that just ran the error-severity tests on
    this database; anything but 0 raises PublishError before the database is touched.
    """
    if gates_exit_code != 0:
        raise PublishError(f"an error-severity gate failed (dbt exit {gates_exit_code}); "
                           "the app tables were not touched")
    try:
        with psycopg.connect(url) as conn:
            counts = _replace(conn)
            conn.commit()
            summary = _switch_summary(conn)
            # #258 (AC-11-49): dishes new after the relabel load are published hidden; the PR states this number.
            log.info("dishes published as relabel_pending (hidden from every user until their composition is "
                     "reviewed, AC-11-49): %s", f"{summary['pending']:,}")
            # #264 (AC-11-56): dishes switched to catalog after a passed spot check of their draft composition, and
            # per rule how many of them a user with only that rule can see (counts only, never dish rows)
            log.info("dishes switched from relabel_pending to catalog (AC-11-56): %s; still relabel_pending: %s; "
                     "visible to a user with only this rule: %s", f"{summary['switched']:,}",
                     f"{summary['pending']:,}", ", ".join(f"{r} {n:,}" for r, n in summary["visible"].items()))
    except (psycopg.Error, EngineConfigError) as e:
        raise PublishError(f"publish rolled back, the app tables keep their previous rows: {e}") from e
    return counts


def _switch_summary(conn: psycopg.Connection) -> dict[str, Any]:
    """#264 (AC-11-56 Report): counts only, never dish rows. `switched`: published `catalog` dishes that came from the
    relabel (catalog_source `flavor_hunter_relabel`); `pending`: dishes still `relabel_pending`; `flagged`: of them,
    the dishes the label-composition check lists (None before the draft models exist); `visible`: per rule, the
    switched dishes a user with only that rule can see (status compatible, omit_on_request or variant_only)."""
    switched, pending = conn.execute(
        """select count(*) filter (where source = 'catalog' and catalog_source = 'flavor_hunter_relabel'),
                  count(*) filter (where source = 'relabel_pending')
             from public.dishes""").fetchone()  # type: ignore[misc]
    visible = conn.execute(
        """select x.rule::text, count(*) filter (where d.dish_id is not null and x.status::text in
                  ('compatible', 'omit_on_request', 'variant_only'))
             from public.dish_dietary x
             left join public.dishes d
               on d.dish_id = x.dish_id and d.source = 'catalog' and d.catalog_source = 'flavor_hunter_relabel'
            group by x.rule order by x.rule::text""").fetchall()
    from flavor_pipeline.composition_draft import flagged_pending_count

    return {"switched": switched, "pending": pending, "flagged": flagged_pending_count(conn),
            "visible": {r: n for r, n in visible}}


def switch_summary(url: str) -> dict[str, Any]:
    """The AC-11-56 switch counts of the published catalog, for the run report."""
    with psycopg.connect(url) as conn:
        return _switch_summary(conn)


def format_counts(counts: dict[str, int]) -> list[str]:
    w = max(len(k) for k in counts)
    return [f"  public.{t:<{w}} {n:>8,}" for t, n in counts.items()]
