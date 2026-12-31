"""Command line: `uv run --project pipeline flavor-pipeline <command>`.

Phase 1 (files): run, fetch, stage, config. Phase 2 (database): migrate, load, load-relabel, load-popularity,
load-country-codes, load-claude-labels, dbt, publish, all,
export-catalog, export-study, export-regression-catalog.
"""

import argparse
import json
import logging
import sys

from flavor_pipeline.config import Config, load_config
from flavor_pipeline.fetch.http import FetchError


def _common(p: argparse.ArgumentParser) -> None:
    p.add_argument("--catalog-csv", help="our dish catalog CSV (env FH_CATALOG_CSV)")
    p.add_argument("--catalog-countries", dest="catalog_countries_json",
                   help="prototype data JSON with per-dish country code `co` (env FH_CATALOG_COUNTRIES_JSON)")
    p.add_argument("--external-dir", help="raw external data folder (env FH_EXTERNAL_DIR)")
    p.add_argument("--staging-dir", help="staging output folder (env FH_STAGING_DIR)")


def _db(p: argparse.ArgumentParser) -> None:
    p.add_argument("--database-url", help="Postgres URL (default: env DATABASE_URL, then the repo's .env)")


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="flavor-pipeline", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p_run = sub.add_parser("run", help="fetch (or reuse) raw sources, build staging, write the DQ report")
    p_fetch = sub.add_parser("fetch", help="fetch raw sources only")
    p_stage = sub.add_parser("stage", help="build staging from raw files already on disk (no network)")
    p_cfg = sub.add_parser("config", help="print the resolved paths and where each came from")
    p_mig = sub.add_parser("migrate", help="apply pending supabase/migrations/*.sql to DATABASE_URL")
    p_load = sub.add_parser("load", help="truncate + COPY every staging CSV into its raw.* table (one transaction)")
    p_relabel = sub.add_parser(
        "load-relabel",
        help="check the relabel delivery (outside the repo, sha256 manifest, rubric v2.3/v2.4, one row per dish "
             "id) and upsert it into raw.relabel_dishes + raw.relabel_flavour_sources (one transaction)")
    p_relabel.add_argument("--dishes", required=True, help="staged_dishes_v2.4.csv of the delivery")
    p_relabel.add_argument("--sources", required=True, help="staged_flavour_sources_v2.4.csv of the delivery")
    p_relabel.add_argument("--manifest", required=True, help="MANIFEST_outputs_v2.4.sha256 of the delivery")
    p_pop = sub.add_parser(
        "load-popularity",
        help="check the popularity delivery pop-v1 (outside the repo, sha256 manifest, scores in [0, 1], one row per "
             "dish id) and upsert it into raw.dish_popularity (one transaction)")
    p_pop.add_argument("--file", required=True, help="dish_popularity.csv of the delivery")
    p_pop.add_argument("--manifest", required=True,
                       help="MANIFEST_pop-v1.sha256 of the delivery (paths relative to its own folder)")
    p_cc = sub.add_parser(
        "load-country-codes",
        help="check the relabel rows' country-code side file (outside the repo, sha256 manifest, one row per dish "
             "id, known codes, blank only when shared) and upsert it into raw.relabel_country_codes (#264)")
    p_cc.add_argument("--file", required=True, help="country_codes_v24_new.csv of the delivery")
    p_cc.add_argument("--manifest", required=True,
                      help="its sha256 manifest (`<sha256>  full_v24/<file>`, paths relative to the manifest "
                           "folder's parent)")
    p_claude = sub.add_parser(
        "load-claude-labels",
        help="check a Claude dietary label delivery (#431, AC-11-108: git-ignored paths, sha256 against its "
             "manifest, two different passes, one row per pair of inputs.json, dishes in scope) and upsert it into "
             "raw.dietary_claude_labels (one transaction)")
    p_claude.add_argument("--labels", required=True, help="labels.csv of the delivery")
    p_claude.add_argument("--manifest", required=True, help="manifest.json of the delivery")
    p_claude.add_argument("--inputs", required=True, help="the inputs.json the labeller read")
    p_dbt = sub.add_parser("dbt", help="run dbt in pipeline/dbt against DATABASE_URL, e.g. `dbt build`")
    p_pub = sub.add_parser("publish", help="run the error-severity dbt tests, then copy the marts into the app "
                                           "catalog tables (one transaction; nothing written if a test fails)")
    p_all = sub.add_parser("all", help="end to end: fetch -> stage -> migrate -> load -> dbt build -> "
                                       "data-quality report + mart exports -> publish -> run report")
    p_exp = sub.add_parser("export-catalog",
                           help="write the published catalog (dim_dish + dish_dietary marts) as JSON for the "
                                "web app's 8,192 rule-set eligibility test")
    p_exp.add_argument("--out", required=True, help="output JSON file (a build artefact: keep it out of git)")
    p_study = sub.add_parser("export-study",
                             help="write the model-study export (flavor-hunter-eval-export/1): random study ids "
                                  "only, no user id, email or typed text (AC-09-17)")
    p_study.add_argument("--out", help="output JSON file; inside the repo it must be git-ignored "
                                       "(default data/staging/model_eval/study-export.json)")
    p_study.add_argument("--test-study-id", action="append", default=[],
                         help="mark this rater's study id as a test session (repeatable)")
    p_study.add_argument("--engine-version", help="engine_config version to export (default: the active one)")
    p_reg = sub.add_parser("export-regression-catalog",
                           help="write the catalog file for `npm run eval:regression` (flavor-hunter-regression-"
                                "catalog/1, AC-12-21): public.dishes + dish_dietary and the private benchmark file")
    p_reg.add_argument("--benchmarks", required=True,
                       help="the private benchmark file (flavor-hunter-regression-benchmarks/1); outside the repo "
                            "or git-ignored")
    p_reg.add_argument("--benchmarks-sha256", required=True, help="sha256 hex the benchmark file must match")
    p_reg.add_argument("--out", help="output JSON file; inside the repo it must be git-ignored "
                                     "(default data/staging/regression/regression-catalog.json)")
    for p in (p_run, p_fetch, p_all):
        p.add_argument("--refresh", action="store_true", help="re-download even if raw files exist")
        p.add_argument("--offline", action="store_true", help="never use the network; fail if files missing")
    p_all.add_argument("--skip-fetch", action="store_true", help="build staging from raw files on disk (= stage)")
    p_all.add_argument("--no-migrate", action="store_true",
                       help="never change the schema: before any step, stop (writing nothing) if a migration "
                            "file is not yet applied to the database (the weekly run uses this)")
    p_fetch.add_argument("--source", choices=["worldcuisines", "wikidata", "all"], default="all")
    for p in (p_run, p_fetch, p_stage, p_cfg, p_load, p_all):
        _common(p)
    for p in (p_mig, p_load, p_relabel, p_pop, p_cc, p_claude, p_dbt, p_pub, p_all, p_exp, p_study, p_reg):
        _db(p)
    p_dbt.add_argument("dbt_args", nargs=argparse.REMAINDER, help="arguments for dbt (default: build)")
    return ap


def _fetch_ok(failures: list[dict]) -> bool:
    """Print each failed fetch group to stderr. False when a group had no previous file to fall back to."""
    for f in failures:
        if f["fallback"] == "previous_file":
            print(f"warning: {f['source']}/{f['group']} fetch failed; previous file kept: {f['error'][:200]}",
                  file=sys.stderr)
        else:
            print(f"error: {f['source']}/{f['group']} fetch failed and there is no previous file "
                  f"(its data is missing): {f['error'][:200]}", file=sys.stderr)
    return all(f["fallback"] == "previous_file" for f in failures)


def _gate_database_url(cfg: Config, args: argparse.Namespace) -> str | None:
    """#264 (AC-11-56 Switch): the database the composition-draft gate re-runs its label-composition check on, when a
    database URL is configured; else None (with a sheet or review file the gate then approves nothing, status
    `database_required`, #420, AC-11-104).
    #334 (AC-11-68): with nothing to gate the gate only reads it to count the expected review ids it did not check."""
    from flavor_pipeline.database import resolve_database_url

    try:
        return resolve_database_url(getattr(args, "database_url", None))
    except LookupError:
        return None


def _stage(cfg: Config, args: argparse.Namespace, skip_fetch: bool) -> bool:
    """Run fetch + staging. False when staging is incomplete because a fetch group failed without fallback, when
    the composition gate refused because a review file the database knows is missing (#334, AC-11-68), or when its
    draft read failed with a database URL configured (#420, AC-11-104 (f)), or when the Claude label gate found a
    `wrong` it cannot record (#436, AC-11-110 Unrecordable `wrong`)."""
    from flavor_pipeline.report import write_run_report
    from flavor_pipeline.run import (
        claude_gate_lines,
        database_required_stop,
        refused_review_lines,
        review_file_refusal,
        run,
    )

    rep = run(cfg, refresh=getattr(args, "refresh", False), offline=getattr(args, "offline", False),
              skip_fetch=skip_fetch, database_url=_gate_database_url(cfg, args))
    print(rep.to_markdown())
    print(f"staging written to {cfg.staging_dir}")
    print(f"run report written to {write_run_report(cfg)}")
    # [safety] #436 (AC-11-110 Unrecordable `wrong`): the count on every gate run; with N > 0 the gate approved no
    # batch, the staging files are written, then `run` / `stage` exit 1 and `all` stops before migrate
    claude_lines, claude_stop = claude_gate_lines(rep)
    if claude_lines:
        print(claude_lines[0])
    for line in claude_lines[1:]:
        print(f"error: {line}", file=sys.stderr)
    # #384 (AC-11-83 Messages): a refused review file is reported; the exit code is unchanged, so the per-dish
    # approvals of accepted files still load
    for line in refused_review_lines(rep):
        print(f"warning: {line}", file=sys.stderr)
    refusal = review_file_refusal(rep)
    if refusal:
        print(f"error: {refusal}", file=sys.stderr)
        return False
    # [safety] #420 (AC-11-104 (f)): with a database URL a failed draft read (other than a draft model not built yet)
    # is a fault to surface: the staging files are written, then `run` / `stage` exit 1 and `all` stops before migrate
    required = database_required_stop(rep)
    if required:
        print(f"error: {required}; stopped: the draft read failed with a database URL configured (AC-11-104 (f))",
              file=sys.stderr)
        return False
    if not _fetch_ok(rep.fetch_failures):
        print(f"error: staging is incomplete for {rep.incomplete_sources}; re-run to retry the failed groups",
              file=sys.stderr)
        return False
    if claude_stop:
        print(f"error: {claude_lines[0]}; stopped: the Claude label gate approved no batch (AC-11-110)",
              file=sys.stderr)
        return False
    return True


def _migrate(url: str) -> None:
    from flavor_pipeline.database import redact
    from flavor_pipeline.migrate import find_migrations, migrate

    done = migrate(url)
    print(f"migrate ({redact(url)}): {len(done)} applied, {len(find_migrations()) - len(done)} already applied")
    for m in done:
        print(f"  applied {m.path.name}")


def _require_no_pending_migrations(url: str) -> None:
    """`all --no-migrate` (owner decision 2026-12-19): the scheduled run refreshes data only and never changes
    the schema, so a migration file the database has not recorded stops the run before any write."""
    from flavor_pipeline import migrate as mig

    pending = mig.pending_migrations(url)
    if pending:
        names = ", ".join(m.path.name for m in pending)
        raise mig.MigrationError(
            f"{len(pending)} migration(s) pending on the database and --no-migrate is set: {names}. "
            "Nothing was written. Apply them with an owner-approved manual run (`flavor-pipeline migrate`), "
            "then re-run.")
    print("migrations: every file in supabase/migrations/ is already applied")


def _load(url: str, cfg: Config) -> None:
    from flavor_pipeline.load import load

    counts = load(url, cfg.staging_dir)
    print(f"load from {cfg.staging_dir}: {len(counts)} tables, {sum(counts.values()):,} rows (counts match)")
    w = max(len(k) for k in counts)
    for table, n in counts.items():
        print(f"  {table:<{w}} {n:>8,}")


def _removed_dish_rows_block(url: str) -> bool:
    """AC-11-60 Owner gates [stop]: True (and a message per table) when a user row still names a dish id a relabel
    correction merges away; publish would drop that dish from the catalog, so the caller stops before publishing.
    Looked up on the module at call time so tests can replace it."""
    from flavor_pipeline import relabel_corrections as rc

    found = rc.removed_dish_user_rows(url)
    if not found:
        print("pre-check: no user row names a dish id a relabel correction removes")
        return False
    ids = ", ".join(rc.removed_dish_ids())
    print(f"stopped before publish: user rows name a dish id a relabel correction removes ({ids}); "
          "the app tables were not touched, take this to the owner (AC-11-60):", file=sys.stderr)
    for table, n in sorted(found.items()):
        print(f"  {table}: {n} row(s)", file=sys.stderr)
    return True


def _publish(url: str, gates_exit_code: int) -> dict[str, int]:
    from flavor_pipeline import publish as pub

    counts = pub.publish(url, gates_exit_code=gates_exit_code)
    print(f"publish: {len(counts)} app tables replaced, {sum(counts.values()):,} rows (counts match the marts)")
    for line in pub.format_counts(counts):
        print(line)
    return counts


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    cfg = load_config({k: getattr(args, k, None) for k in
                       ("catalog_csv", "catalog_countries_json", "external_dir", "staging_dir")})
    # imported lazily so phase-1 commands work without a database driver loaded
    from flavor_pipeline.country_codes import CountryCodeError
    from flavor_pipeline.database import resolve_database_url
    from flavor_pipeline.load import LoadError
    from flavor_pipeline.migrate import MigrationError
    from flavor_pipeline.popularity import PopularityError
    from flavor_pipeline.publish import PublishError
    from flavor_pipeline.relabel import RelabelError

    try:
        if args.cmd == "config":
            print(json.dumps({"config_file": str(cfg.config_file), "catalog_csv": str(cfg.catalog_csv),
                              "catalog_countries_json": str(cfg.catalog_countries_json),
                              "external_dir": str(cfg.external_dir), "staging_dir": str(cfg.staging_dir),
                              "origins": dict(cfg.origins)}, indent=1, ensure_ascii=False))
            return 0
        if args.cmd == "fetch":
            from flavor_pipeline.run import fetch_failures, fetch_sources

            srcs = ("worldcuisines", "wikidata") if args.source == "all" else (args.source,)
            manifests = fetch_sources(cfg, refresh=args.refresh, offline=args.offline, sources=srcs)
            for name, m in manifests.items():
                print(f"{name}: {len(m['files'])} files, fetched this run: {m['groups_fetched_this_run']}")
            return 0 if _fetch_ok(fetch_failures(manifests)) else 1
        if args.cmd in ("run", "stage"):
            return 0 if _stage(cfg, args, skip_fetch=args.cmd == "stage") else 1

        url = resolve_database_url(args.database_url)
        if args.cmd == "migrate":
            _migrate(url)
            return 0
        if args.cmd == "load":
            _load(url, cfg)
            return 0
        if args.cmd == "load-relabel":
            from flavor_pipeline import relabel

            counts = relabel.load_relabel(url, args.dishes, args.sources, args.manifest)
            print("load-relabel: files match the manifest; rows in the raw tables after the upsert:")
            for table, n in counts.items():
                print(f"  {table:<28} {n:>8,}")
            print(f"dishes to publish as relabel_pending (new after this load, hidden from every user until their "
                  f"composition is reviewed, AC-11-49): {relabel.new_dish_count(url):,}")
            print("next: `flavor-pipeline dbt build` (relabel gates), then `flavor-pipeline publish`")
            return 0
        if args.cmd == "load-popularity":
            from flavor_pipeline import popularity

            counts = popularity.load_popularity(url, args.file, args.manifest)
            print("load-popularity: file matches the manifest; rows in the raw table after the upsert:")
            for table, n in counts.items():
                print(f"  {table:<28} {n:>8,}")
            print("next: `flavor-pipeline dbt build` (popularity gates), then `flavor-pipeline publish`")
            return 0
        if args.cmd == "load-country-codes":
            from flavor_pipeline import country_codes

            counts = country_codes.load_country_codes(url, args.file, args.manifest)
            print("load-country-codes: file matches the manifest; rows in the raw table after the upsert:")
            for table, n in counts.items():
                print(f"  {table:<28} {n:>8,}")
            print("next: `flavor-pipeline dbt build` (country check), then `flavor-pipeline publish`")
            return 0
        if args.cmd == "load-claude-labels":
            from flavor_pipeline.label import claude

            c = claude.load_claude_labels(url, args.labels, args.manifest, args.inputs)
            print(f"load-claude-labels: files match the manifest; {c['rows']:,} rows, {c['written']:,} written, "
                  f"{c['unchanged']:,} unchanged in raw.dietary_claude_labels")
            print(f"pairs whose status is no longer unknown in the database (loaded; the derivation ignores them, "
                  f"AC-11-107 (c)): {c['no_longer_unknown']:,}")
            print("next: `flavor-pipeline dbt build`, then `python -m flavor_pipeline.label claude-sheet` for the "
                  "owner's spot check (no `compatible` applies before its batch is approved)")
            return 0
        if args.cmd == "export-catalog":
            from flavor_pipeline.export_catalog import export_catalog

            summary = export_catalog(url, args.out)
            counts = ", ".join(f"{k} {v:,}" for k, v in summary["status_counts"].items())
            print(f"export-catalog: {summary['n_dishes']:,} dishes x 13 rules written to {summary['out']} ({counts})")
            return 0
        if args.cmd == "export-study":
            from flavor_pipeline import study_export as se

            s = se.export_study(url, args.out or se.DEFAULT_OUT, args.test_study_id, args.engine_version)
            print(f"export-study: {s['participants']} raters, {s['ratings']} ratings, {s['app_users']} app users, "
                  f"{s['app_feedback']} feedback answers, {s['app_signals']} signals, {s['dishes']:,} dishes "
                  f"(engine {s['engine_version']}) written to {s['out']}")
            return 0
        if args.cmd == "export-regression-catalog":
            from flavor_pipeline import regression_export as rx

            s = rx.export_regression_catalog(url, args.out or rx.DEFAULT_OUT, benchmarks=args.benchmarks,
                                             benchmarks_sha256=args.benchmarks_sha256)
            print(f"export-regression-catalog: {s['n_rows']:,} dish rows and {s['n_benchmarks']} benchmarks "
                  f"written to {s['out']} (keep it out of git)")
            return 0
        from flavor_pipeline.dbt import run_dbt

        if args.cmd == "dbt":
            return run_dbt(args.dbt_args or ["build"], url)
        if args.cmd == "publish":
            from flavor_pipeline.publish import report_guard_failures, run_gates

            if _removed_dish_rows_block(url):
                return 1
            print("== 1/2 gates (dbt test on the published marts and everything upstream)")
            code = run_gates(url)
            if code != 0 and (dq := report_guard_failures(url, cfg.staging_dir)):
                print(f"norm_guard_free refused texts (AC-11-103 Guard): dish, field, code point and position in {dq}")
            print("== 2/2 publish")
            _publish(url, gates_exit_code=code)
            return 0
        # all: every layer, every dbt test, both reports, the mart exports and publish; no manual step (AC-11-01)
        from flavor_pipeline import report as rpt

        if args.no_migrate:
            _require_no_pending_migrations(url)
        print("== 1/6 fetch + stage")
        if not _stage(cfg, args, skip_fetch=args.skip_fetch):
            print("stopped before the database: staging is incomplete or refused (see the errors above)")
            return 1
        if args.no_migrate:
            print("== 2/6 migrate: skipped (--no-migrate; every migration is already applied)")
        else:
            print("== 2/6 migrate")
            _migrate(url)
        print("== 3/6 load")
        _load(url, cfg)
        print("== 4/6 dbt build")
        code = run_dbt(["build"], url)
        if code != 0:
            print(f"dbt build failed (exit {code}): stopped before publish, the app tables were not touched")
            from flavor_pipeline.publish import report_guard_failures

            if dq := report_guard_failures(url, cfg.staging_dir):
                print(f"norm_guard_free refused texts (AC-11-103 Guard): dish, field, code point and position in {dq}")
            # database_url: the report counts the popularity rows dropped for retired dish ids (#355)
            print(f"run report written to {rpt.write_run_report(cfg, dbt_build_exit_code=code, database_url=url)}")
            return code
        print("== 5/6 data-quality report + mart exports")
        print(f"report written to {rpt.write_dq_report(url, cfg.staging_dir)}")
        marts = rpt.export_marts(url, cfg.staging_dir / rpt.MART_EXPORT_DIR)
        print(f"{len(marts)} marts exported to {cfg.staging_dir / rpt.MART_EXPORT_DIR} (rows sorted, byte-stable)")
        print("== 6/6 publish")
        if _removed_dish_rows_block(url):
            return 1
        published = _publish(url, gates_exit_code=code)
        # database_url: the report reads the AC-11-56 switch counts of the catalog just published (#264)
        md = rpt.write_run_report(cfg, marts=marts, dbt_build_exit_code=code, published=published,
                                  database_url=url)
        print(f"run report written to {md}")
        print("all steps passed")
        return 0
    except (FetchError, FileNotFoundError, LookupError, ValueError, MigrationError, LoadError, PublishError,
            RelabelError, PopularityError, CountryCodeError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    except Exception as e:  # e.g. database unreachable: one readable line, not a traceback
        import psycopg

        if isinstance(e, psycopg.OperationalError):
            print(f"error: cannot connect to the database: {e}", file=sys.stderr)
            return 1
        raise


if __name__ == "__main__":
    raise SystemExit(main())
