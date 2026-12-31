"""Orchestration: fetch (or reuse) raw sources, build staging tables, write the data-quality report."""

import json
import logging
import time
from collections import Counter
from datetime import UTC, datetime
from typing import Any

from flavor_pipeline import (
    composition_draft,
    countries,
    native_corrections,
    native_draft,
    origin_draft,
    origins,
    search_names,
)
from flavor_pipeline.config import Config
from flavor_pipeline.fetch import count_rows
from flavor_pipeline.fetch import wikidata as wd_fetch
from flavor_pipeline.fetch import worldcuisines as wc_fetch
from flavor_pipeline.fetch.http import Sleep, Transport, urllib_transport
from flavor_pipeline.io import sha256_file, utc_now, write_csv
from flavor_pipeline.label import claude as claude_labels
from flavor_pipeline.label import dietary as llm_dietary
from flavor_pipeline.match import CANDIDATE_COLUMNS, build_candidates
from flavor_pipeline.match import native as wd_native
from flavor_pipeline.quality import QualityReport, Step, write_report
from flavor_pipeline.staging import catalog as st_catalog
from flavor_pipeline.staging import wikidata as st_wd
from flavor_pipeline.staging import worldcuisines as st_wc

log = logging.getLogger(__name__)

# Staging file names (phase 2 loads these into the raw/staging schemas).
OUT = {
    "catalog": "catalog_dishes.csv",
    "catalog_rejects": "catalog_rejects.csv",
    "wc": "worldcuisines_dishes.csv",
    "wc_aliases": "worldcuisines_aliases.csv",
    "wd": "wikidata_items.csv",
    "wd_aliases": "wikidata_aliases.csv",
    "wd_dropped": "wikidata_dropped.csv",
    "countries": "countries.csv",
    "country_labels": "country_label_map.csv",
    "match_candidates": "external_match_candidates.csv",
    "wd_native_labels": "wikidata_native_labels.csv",
    "wd_native_altlabels": "wikidata_native_altlabels.csv",
    "native_name_drafts": "native_name_drafts.csv",
    "search_name_forms": "search_name_forms.csv",
    "dietary_llm_labels": "dietary_llm_labels.csv",
    "dish_origins": "dish_origins.csv",
    "composition_draft_approvals": "composition_draft_approvals.csv",
    # #334 (AC-11-67): the owner's composition verdicts, loaded before the approvals
    "composition_owner_reviews": composition_draft.VERDICT_FILE,
    # #390 (AC-11-88): the `wrong` rows of scannable refused review files, loaded before the verdicts
    "composition_refused_wrongs": composition_draft.REFUSED_WRONGS_FILE,
    # #431 (AC-11-110): the owner's verdicts on the Claude label sheet and the approved batches, loaded in this order
    "dietary_label_reviews": claude_labels.REVIEWS_FILE,
    "dietary_label_batch_approvals": claude_labels.APPROVALS_FILE,
}
COUNTRY_COLUMNS = ["iso2", "display_name", "n_catalog", "n_worldcuisines", "n_wikidata"]
LABEL_COLUMNS = ["source", "raw_label", "kind", "iso2", "region_hints", "rows"]


def _manifest_summary(m: dict[str, Any]) -> dict[str, Any]:
    origins = Counter(f["origin"] for f in m["files"])
    return {"files": len(m["files"]), **{f"files_{k}": v for k, v in origins.items()},
            "rows": sum(f["rows"] or 0 for f in m["files"]), "manifest": "manifest.json",
            "missing_offline": m.get("groups_missing_offline", [])}


def fetch_sources(cfg: Config, *, refresh: bool = False, offline: bool = False,
                  sources: tuple[str, ...] = ("worldcuisines", "wikidata"),
                  transport: Transport | None = None, sleep: Sleep | None = None) -> dict[str, dict[str, Any]]:
    """Fetch or reuse raw files. Offline: never touch the network, list what is missing instead.

    A failed group does not raise: each manifest lists it under `groups_failed_this_run` (see
    `fetch_failures`), so the other groups and sources can still be staged.
    """
    t = transport or urllib_transport
    s = sleep or time.sleep
    out: dict[str, dict[str, Any]] = {}
    if "worldcuisines" in sources:
        out["worldcuisines"] = wc_fetch.fetch(cfg.worldcuisines_dir, refresh=refresh, offline=offline,
                                              transport=t, sleep=s)
    if "wikidata" in sources:
        out["wikidata"] = wd_fetch.fetch(cfg.wikidata_dir, refresh=refresh, offline=offline, transport=t,
                                         sleep=s)
    return out


def fetch_failures(manifests: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    """Failed groups across sources: {source, group, error, fallback}."""
    return [{"source": name, **f} for name, m in manifests.items() for f in m.get("groups_failed_this_run", [])]


def build_country_tables(catalog_rows: list[dict[str, Any]], wc_rows: list[dict[str, Any]],
                         wd_rows: list[dict[str, Any]], extra_codes: frozenset[str] = frozenset()
                         ) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """(country dimension, raw label -> code map with row counts) for review and for phase 2.

    `extra_codes`: other places a dish refers to (the inspired-by places of #210), so each is a places row too."""
    use: dict[str, Counter[str]] = {"catalog": Counter(), "worldcuisines": Counter(), "wikidata": Counter()}
    for r in catalog_rows:
        if r["country_code"]:
            use["catalog"][r["country_code"]] += 1
    for name, rows in (("worldcuisines", wc_rows), ("wikidata", wd_rows)):
        for r in rows:
            use[name].update(r["country_codes"])
    codes = sorted(set().union(*use.values(), extra_codes))
    dim = [{"iso2": c, "display_name": countries.display_name(c), "n_catalog": use["catalog"][c],
            "n_worldcuisines": use["worldcuisines"][c], "n_wikidata": use["wikidata"][c]} for c in codes]
    labels: Counter[tuple[str, str]] = Counter()
    for name, rows in (("worldcuisines", wc_rows), ("wikidata", wd_rows)):
        for r in rows:
            for lab in r["countries_raw"]:
                labels[(name, lab)] += 1
    lab_rows = []
    for (src, lab), n in sorted(labels.items(), key=lambda kv: (kv[0][0], -kv[1], kv[0][1])):
        kind, iso, hints = countries.classify(lab)
        lab_rows.append({"source": src, "raw_label": lab, "kind": kind, "iso2": iso,
                         "region_hints": sorted(hints), "rows": n})
    return dim, lab_rows


def run(cfg: Config, *, refresh: bool = False, offline: bool = False, skip_fetch: bool = False,
        transport: Transport | None = None, sleep: Sleep | None = None,
        database_url: str | None = None) -> QualityReport:
    """Fetch (or reuse), stage and report. Failed fetch groups are listed in `report.fetch_failures`
    and staging continues on the files that exist (callers check `report.incomplete_sources`).
    `database_url`: the composition-draft gate re-runs its label-composition check on that database's current drafts
    (#264, AC-11-56); without it the gate reads the drafts file of the last `sheet` command."""
    started = datetime.now(UTC)
    report = QualityReport(run_id=started.strftime("%Y%m%dT%H%M%SZ"), started_at=started.isoformat(
        timespec="seconds"))

    # ---- raw layer
    if not skip_fetch:
        manifests = fetch_sources(cfg, refresh=refresh, offline=offline, transport=transport, sleep=sleep)
        for name, m in manifests.items():
            report.inputs[name] = {"folder": str(cfg.external_dir / name), **_manifest_summary(m)}
        report.fetch_failures = fetch_failures(manifests)
    for p in (cfg.catalog_csv, cfg.catalog_countries_json):
        if not p.exists():
            raise FileNotFoundError(
                f"catalog input not found: {p}\nSet FH_CATALOG_CSV / FH_CATALOG_COUNTRIES_JSON or edit "
                "pipeline/config.toml (see pipeline/README.md).")
    report.inputs["catalog_csv"] = {"path": str(cfg.catalog_csv), "origin": cfg.origins["catalog_csv"],
                                    "rows": count_rows(cfg.catalog_csv), "sha256": sha256_file(cfg.catalog_csv)}
    report.inputs["catalog_countries_json"] = {
        "path": str(cfg.catalog_countries_json), "origin": cfg.origins["catalog_countries_json"],
        "sha256": sha256_file(cfg.catalog_countries_json)}

    # ---- staging
    raw_catalog = st_catalog.load_csv(cfg.catalog_csv)
    co_by_id = st_catalog.load_country_codes(cfg.catalog_countries_json)
    report.add(Step("catalog", "read_csv", len(raw_catalog), len(raw_catalog),
                    notes={"prototype_country_codes": len(co_by_id)}))
    cat_rows, cat_rejects, items = st_catalog.stage(raw_catalog, co_by_id)
    report.add(*items)

    # ---- dish origins (#210): the reviewed seed moves a dish to the place it was created (dish id unchanged)
    origins_seed_path = cfg.catalog_csv.parent / origins.SEED_FILE
    origins_seed = origins.load_seed(origins_seed_path)
    if origins_seed_path.exists():
        report.inputs["dish_origins_csv"] = {"path": str(origins_seed_path), "rows": len(origins_seed),
                                             "sha256": sha256_file(origins_seed_path)}
    cat_rows, step = origins.apply_seed(cat_rows, origins_seed)
    report.add(step)

    wc_json = cfg.worldcuisines_dir / wc_fetch.JSON_FILE
    if not wc_json.exists():
        raise FileNotFoundError(f"{wc_json} missing: run without --offline first")
    wc_rows, wc_alias, items = st_wc.stage(st_wc.load_json(wc_json))
    report.add(*items)

    if not (cfg.wikidata_dir / "labels.json").exists():
        raise FileNotFoundError(f"{cfg.wikidata_dir / 'labels.json'} missing: run without --offline first")
    wd_rows, wd_alias, wd_dropped, items = st_wd.stage(st_wd.folder_loader(cfg.wikidata_dir))
    report.add(*items)

    native: dict[str, list[dict[str, Any]]] = {}
    for query in (wd_native.QUERY_NAME, wd_native.ALT_QUERY_NAME):
        native_file = cfg.wikidata_dir / f"{query}.json"
        native_raw = json.loads(native_file.read_text(encoding="utf-8")) if native_file.exists() else []
        native[query], step = wd_native.native_labels(native_raw, wd_rows, query_name=query)
        if not native_file.exists():
            step.notes["missing_file"] = f"{native_file.name}: run `flavor-pipeline fetch` online to add native names"
        report.add(step)
    native_rows, native_alt_rows = native[wd_native.QUERY_NAME], native[wd_native.ALT_QUERY_NAME]

    # ---- search names (#175): LLM drafts behind their spot-check gate, then every non-English name's forms
    draft_rows, step = native_draft.gate(cfg.external_dir / native_draft.DRAFT_DIR)
    report.add(step)
    # #365 (AC-11-63): the hand-corrected native names get their forms (and script variants) like any native name;
    # `load` refills raw.native_name_corrections from the same committed file. Only entries for dishes of this catalog
    # (an entry for another dish id is skipped by dbt anyway, and the staging fixture stays independent of the file)
    staged_ids = {r["dish_id"] for r in cat_rows}
    corrected = [c for c in native_corrections.load_corrections()
                 if c.native_name and c.lang and c.dish_id in staged_ids]
    form_rows, step = search_names.build_forms([
        *(search_names.NameIn(r["native_name"], r["lang"], "wikimedia") for r in native_rows + native_alt_rows),
        *(search_names.NameIn(r["alias"], r["language"] or "", "language_name") for r in wc_alias),
        *(search_names.NameIn(r["native_name"], r["lang"], "bcp47") for r in draft_rows),
        *(search_names.NameIn(c.native_name, c.lang, "bcp47") for c in corrected),
    ])
    report.add(step)

    # ---- LLM shellfish / egg / soy labels (#96): `compatible` only behind each rule's spot-check gate
    dietary_label_rows, steps = llm_dietary.gate(cfg.external_dir / llm_dietary.LABEL_DIR)
    report.add(*steps)

    # ---- Claude dietary labels (#431, AC-11-110): the owner's verdicts, and the approved batches (database only)
    claude_review_rows, claude_approval_rows, step = claude_labels.gate(
        cfg.external_dir / claude_labels.LABEL_DIR, database_url=database_url)
    report.add(step)

    # ---- dish origins (#210): seed rows, plus LLM drafts only behind their spot-check gate
    origin_draft_rows, step = origin_draft.gate(cfg.external_dir / origin_draft.DRAFT_DIR)
    report.add(step)
    origin_rows, step = origins.stage_origins(cat_rows, origins_seed, origin_draft_rows)
    report.add(step)

    # ---- draft composition of the relabel_pending dishes (#264): approvals only behind the owner's spot check;
    # #334 (AC-11-67, AC-11-68): the owner's verdicts too; a refused gate stages neither (the caller exits 1);
    # #390 (AC-11-88): and the `wrong` rows of scannable refused review files
    approval_rows, verdict_rows, refused_wrong_rows, step = composition_draft.gate_all(
        cfg.external_dir / composition_draft.DRAFT_DIR, database_url=database_url)
    report.add(step)

    # ---- external matching (candidates only; never changes a catalog value)
    match_rows, step = build_candidates(cat_rows, wd_rows, wc_rows)
    report.add(step)

    dim, lab_map = build_country_tables(cat_rows, wc_rows, wd_rows,
                                        frozenset(origins.inspired_by_codes(origin_rows)))
    kinds = Counter(r["kind"] for r in lab_map)
    report.add(Step("places", "map_country_labels", len(lab_map), kinds["country"],
                    dropped={k: n for k, n in kinds.items() if k != "country"},
                    notes={"places": len(dim)}))
    report.unmapped_places = [{"source": r["source"], "raw_label": r["raw_label"], "rows": r["rows"]}
                              for r in lab_map if r["kind"] == "unmapped"]

    s = cfg.staging_dir
    outputs = {
        OUT["catalog"]: (cat_rows, st_catalog.COLUMNS),
        OUT["catalog_rejects"]: (cat_rejects, st_catalog.REJECT_COLUMNS),
        OUT["wc"]: (wc_rows, st_wc.COLUMNS),
        OUT["wc_aliases"]: (wc_alias, st_wc.ALIAS_COLUMNS),
        OUT["wd"]: (wd_rows, st_wd.COLUMNS),
        OUT["wd_aliases"]: (wd_alias, st_wd.ALIAS_COLUMNS),
        OUT["wd_dropped"]: (wd_dropped, st_wd.DROPPED_COLUMNS),
        OUT["countries"]: (dim, COUNTRY_COLUMNS),
        OUT["country_labels"]: (lab_map, LABEL_COLUMNS),
        OUT["match_candidates"]: (match_rows, CANDIDATE_COLUMNS),
        OUT["wd_native_labels"]: (native_rows, wd_native.COLUMNS),
        OUT["wd_native_altlabels"]: (native_alt_rows, wd_native.COLUMNS),
        OUT["native_name_drafts"]: (draft_rows, native_draft.DRAFT_COLUMNS),
        OUT["search_name_forms"]: (form_rows, search_names.FORM_COLUMNS),
        OUT["dietary_llm_labels"]: (dietary_label_rows, llm_dietary.LOAD_COLUMNS),
        OUT["dish_origins"]: (origin_rows, origins.STAGING_COLUMNS),
        OUT["composition_draft_approvals"]: (approval_rows, composition_draft.APPROVAL_COLUMNS),
        OUT["composition_owner_reviews"]: (verdict_rows, composition_draft.VERDICT_COLUMNS),
        OUT["composition_refused_wrongs"]: (refused_wrong_rows, composition_draft.REFUSED_WRONGS_COLUMNS),
        OUT["dietary_label_reviews"]: (claude_review_rows, claude_labels.REVIEW_COLUMNS),
        OUT["dietary_label_batch_approvals"]: (claude_approval_rows, claude_labels.APPROVAL_COLUMNS),
    }
    for fname, (rows, cols) in outputs.items():
        report.outputs[fname] = write_csv(s / fname, rows, cols)

    report.finished_at = utc_now()
    write_report(report, s)
    return report


def review_file_refusal(report: QualityReport) -> str | None:
    """#334 (AC-11-68 Refusal): the composition gate's refusal message when a review file the database knows is
    missing from the draft folder or (#383, Present but refused) present but refused by the gate, else None."""
    for s in report.steps:
        if s.step == "composition_draft_gate" and s.notes.get("status") in (composition_draft.REFUSED,
                                                                            composition_draft.UNREADABLE):
            return str(s.notes.get("message") or composition_draft.REFUSED)
    return None


def database_required_stop(report: QualityReport) -> str | None:
    """#420 (AC-11-104 (f)) [safety]: with a database URL, the composition gate's `database_required` line when its
    draft read failed for any reason other than the not-built-yet carve-out (the caller stops the run), else None.
    The carve-out's status is `draft_not_built` (the run goes on). The gate sets `draft_read_stops_run` only when a
    URL was given; without a URL the run goes on (AC-11-104 (d))."""
    for s in report.steps:
        if (s.step == "composition_draft_gate" and s.notes.get("status") == composition_draft.DATABASE_REQUIRED
                and s.notes.get("draft_read_stops_run", False) is not False):
            return str(s.notes.get("database_required") or composition_draft.DATABASE_REQUIRED_MSG)
    return None


def claude_gate_lines(report: QualityReport) -> tuple[list[str], bool]:
    """#436 (AC-11-110 Unrecordable `wrong`) [safety]: the Claude label gate's "unrecordable wrong rows: N" line and
    one reason line per row, and True when N > 0 (the caller stops the run: `run` / `stage` exit 1, `all` stops
    before migrate). ([], False) when the gate did not run."""
    for s in report.steps:
        if s.step == "claude_label_gate":
            return claude_labels.unrecordable_lines(s.notes), s.notes.get("status") == claude_labels.UNRECORDABLE
    return [], False


def refused_review_lines(report: QualityReport) -> list[str]:
    """#384 (AC-11-83 Messages): the composition gate's lines for each refused review file (empty when none)."""
    for s in report.steps:
        if s.step == "composition_draft_gate":
            return composition_draft.refused_file_lines(s.notes)
    return []
