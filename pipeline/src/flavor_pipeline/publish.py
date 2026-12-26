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

import logging

import psycopg
from psycopg import sql

from flavor_pipeline.dbt import run_dbt
from flavor_pipeline.engine_config import EngineConfigError, read_seed, write_engine_config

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
# the published marts, everything upstream of them and every test on those models: the gates for `publish`
GATE_SELECT: tuple[str, ...] = ("--select", *(f"+{m}" for m in MART_OF.values()),
                                "--indirect-selection", "cautious")
_LOCK_KEY = "flavor-pipeline publish"
log = logging.getLogger(__name__)


class PublishError(RuntimeError):
    pass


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
            # #258 (AC-11-49): dishes new after the relabel load are published hidden; the PR states this number.
            pending = conn.execute("select count(*) from public.dishes where source = 'relabel_pending'").fetchone()[0]
            log.info("dishes published as relabel_pending (hidden from every user until their composition is "
                     "reviewed, AC-11-49): %s", f"{pending:,}")
            # #264 (AC-11-56): dishes switched to catalog after a passed spot check of their draft composition, and
            # per rule how many of them a user with only that rule can see (counts only, never dish rows)
            switched = conn.execute("select count(*) from public.dishes where source = 'catalog' "
                                    "and catalog_source = 'flavor_hunter_relabel'").fetchone()[0]
            if switched:
                visible = conn.execute(
                    """select x.rule, count(*) filter (where x.status::text in
                              ('compatible', 'omit_on_request', 'variant_only'))
                         from public.dishes d join public.dish_dietary x on x.dish_id = d.dish_id
                        where d.source = 'catalog' and d.catalog_source = 'flavor_hunter_relabel'
                        group by x.rule order by x.rule""").fetchall()
                log.info("dishes switched from relabel_pending to catalog (AC-11-56): %s; still relabel_pending: %s; "
                         "visible to a user with only this rule: %s", f"{switched:,}", f"{pending:,}",
                         ", ".join(f"{r} {n:,}" for r, n in visible))
    except (psycopg.Error, EngineConfigError) as e:
        raise PublishError(f"publish rolled back, the app tables keep their previous rows: {e}") from e
    return counts


def format_counts(counts: dict[str, int]) -> list[str]:
    w = max(len(k) for k in counts)
    return [f"  public.{t:<{w}} {n:>8,}" for t, n in counts.items()]
