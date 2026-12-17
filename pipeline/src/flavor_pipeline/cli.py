"""Command line: `uv run --project pipeline flavor-pipeline run`."""

import argparse
import json
import logging
import sys

from flavor_pipeline.config import load_config
from flavor_pipeline.fetch.http import FetchError
from flavor_pipeline.run import fetch_sources, run


def _common(p: argparse.ArgumentParser) -> None:
    p.add_argument("--catalog-csv", help="our dish catalog CSV (env FH_CATALOG_CSV)")
    p.add_argument("--catalog-countries", dest="catalog_countries_json",
                   help="prototype data JSON with per-dish country code `co` (env FH_CATALOG_COUNTRIES_JSON)")
    p.add_argument("--external-dir", help="raw external data folder (env FH_EXTERNAL_DIR)")
    p.add_argument("--staging-dir", help="staging output folder (env FH_STAGING_DIR)")


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="flavor-pipeline", description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p_run = sub.add_parser("run", help="fetch (or reuse) raw sources, build staging, write the DQ report")
    p_fetch = sub.add_parser("fetch", help="fetch raw sources only")
    p_stage = sub.add_parser("stage", help="build staging from raw files already on disk (no network)")
    p_cfg = sub.add_parser("config", help="print the resolved paths and where each came from")
    for p in (p_run, p_fetch):
        p.add_argument("--refresh", action="store_true", help="re-download even if raw files exist")
        p.add_argument("--offline", action="store_true", help="never use the network; fail if files missing")
    p_fetch.add_argument("--source", choices=["worldcuisines", "wikidata", "all"], default="all")
    for p in (p_run, p_fetch, p_stage, p_cfg):
        _common(p)
    return ap


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    cfg = load_config({k: getattr(args, k, None) for k in
                       ("catalog_csv", "catalog_countries_json", "external_dir", "staging_dir")})
    try:
        if args.cmd == "config":
            print(json.dumps({"config_file": str(cfg.config_file), "catalog_csv": str(cfg.catalog_csv),
                              "catalog_countries_json": str(cfg.catalog_countries_json),
                              "external_dir": str(cfg.external_dir), "staging_dir": str(cfg.staging_dir),
                              "origins": dict(cfg.origins)}, indent=1, ensure_ascii=False))
            return 0
        if args.cmd == "fetch":
            srcs = ("worldcuisines", "wikidata") if args.source == "all" else (args.source,)
            for name, m in fetch_sources(cfg, refresh=args.refresh, offline=args.offline,
                                         sources=srcs).items():
                print(f"{name}: {len(m['files'])} files, fetched this run: {m['groups_fetched_this_run']}")
            return 0
        rep = run(cfg, refresh=getattr(args, "refresh", False), offline=getattr(args, "offline", False),
                  skip_fetch=args.cmd == "stage")
    except (FetchError, FileNotFoundError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    print(rep.to_markdown())
    print(f"staging written to {cfg.staging_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
