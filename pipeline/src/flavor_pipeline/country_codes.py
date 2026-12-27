"""Load the country codes of the relabel rows into raw.relabel_country_codes (#264, AC-11-56). Load only.

The research session delivers `country_codes_v24_new.csv` (columns dish_id, country_code, country_source, note)
outside the repo with a sha256 manifest in the relabel delivery's `<sha256>  full_v24/<file>` format (paths
relative to the manifest folder's parent). `flavor-pipeline load-country-codes --file <csv> --manifest <file>`
refuses the file, before writing anything, unless:

1. neither path is one git would commit (inside the repo and not git-ignored);
2. the CSV is listed in the manifest and its sha256 matches;
3. one row per dish_id; every country_source is one of COUNTRY_SOURCES; every non-blank code is in the country
   list (raw.countries); a blank code appears only with country_source `shared`.

Then it upserts the rows by dish_id in one transaction (a blank code is stored as null): loading one file twice
changes nothing, and a later file never deletes a row it lacks. Precedence in the catalog is dbt's job
(stg_catalog__dishes): a reviewed dish-origins row, then a non-blank catalog code, then this file, then the loader's
rule. No dietary model reads a country.
"""

from __future__ import annotations

import csv
import hashlib
from pathlib import Path

import psycopg
from psycopg import sql

from flavor_pipeline.relabel import _committable, _csv

SCHEMA = "raw"
TABLE = "relabel_country_codes"
QUALIFIED = f"{SCHEMA}.{TABLE}"
COLUMNS = ("dish_id", "country_code", "country_source", "note")
COUNTRY_SOURCES = ("concept", "version", "curated", "subregion", "shared")
MAX_LISTED = 20


class CountryCodeError(RuntimeError):
    pass


def _manifest(path: Path) -> dict[Path, str]:
    base = path.parent.parent
    out: dict[Path, str] = {}
    for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        parts = line.strip().split(None, 1)
        if len(parts) != 2 or len(parts[0]) != 64:
            raise CountryCodeError(f"{path.name}: line {n} is not `<sha256>  <path>`")
        out[(base / parts[1].lstrip("*")).resolve()] = parts[0].lower()
    return out


def _check_sha256(file: Path, manifest: Path) -> None:
    entries = _manifest(manifest)
    want = entries.get(file.resolve())
    if want is None:
        by_name = [h for p, h in entries.items() if p.name == file.name]
        if len(by_name) != 1:
            raise CountryCodeError(f"{file.name} is not listed in the manifest {manifest.name}: refusing to load it")
        want = by_name[0]
    got = hashlib.sha256(file.read_bytes()).hexdigest()
    if got != want:
        raise CountryCodeError(f"{file.name}: sha256 {got} does not match the manifest ({want}); the file changed "
                               "after delivery or the manifest is wrong. Nothing was loaded.")


def _listed(ids: list[str]) -> str:
    return ", ".join(ids[:MAX_LISTED]) + (" ..." if len(ids) > MAX_LISTED else "")


def read_file(csv_path: Path, manifest: Path) -> list[dict[str, str | None]]:
    """Every file check that needs no database; returns the rows (blank code and note as None)."""
    csv_path, manifest = Path(csv_path), Path(manifest)
    for p in (csv_path, manifest):
        if _committable(p):
            raise CountryCodeError(f"{p} is inside the repo and not git-ignored, so git would commit it: the side "
                                   "file stays outside the repo (pass a path outside it)")
        if not p.is_file():
            raise CountryCodeError(f"{p} not found")
    _check_sha256(csv_path, manifest)
    with csv_path.open(newline="", encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        missing = [c for c in COLUMNS if c not in (reader.fieldnames or [])]
        if missing:
            raise CountryCodeError(f"{csv_path.name}: missing columns {missing}")
        raw = list(reader)
    rows: list[dict[str, str | None]] = []
    seen: set[str] = set()
    dup, bad_source, blank_not_shared = [], [], []
    for r in raw:
        dish_id = (r["dish_id"] or "").strip()
        code = (r["country_code"] or "").strip().upper() or None
        source = (r["country_source"] or "").strip()
        if not dish_id:
            raise CountryCodeError(f"{csv_path.name}: a row has no dish_id")
        if dish_id in seen:
            dup.append(dish_id)
        seen.add(dish_id)
        if source not in COUNTRY_SOURCES:
            bad_source.append(dish_id)
        if code is None and source != "shared":
            blank_not_shared.append(dish_id)
        rows.append({"dish_id": dish_id, "country_code": code, "country_source": source,
                     "note": (r["note"] or "").strip() or None})
    if dup:
        raise CountryCodeError(f"{csv_path.name}: more than one row for dish id(s) {_listed(sorted(set(dup)))}")
    if bad_source:
        raise CountryCodeError(f"{csv_path.name}: country_source not one of {', '.join(COUNTRY_SOURCES)} for "
                               f"{_listed(bad_source)}")
    if blank_not_shared:
        raise CountryCodeError(f"{csv_path.name}: a blank country_code is allowed only with country_source shared: "
                               f"{_listed(blank_not_shared)}")
    return rows


def load_country_codes(url: str, csv_path: Path, manifest: Path) -> dict[str, int]:
    """Check the file, then upsert raw.relabel_country_codes by dish_id in one transaction.
    Returns {"raw.relabel_country_codes": rows in the table}."""
    rows = read_file(csv_path, manifest)
    target = sql.Identifier(SCHEMA, TABLE)
    tmp = sql.Identifier(f"_load_{TABLE}")
    cols = sql.SQL(", ").join(map(sql.Identifier, COLUMNS))
    try:
        with psycopg.connect(url) as conn:  # one transaction: commit on success, rollback on any error
            known = {r[0] for r in conn.execute("select iso2 from raw.countries").fetchall()}
            unknown = sorted({r["dish_id"] for r in rows if r["country_code"] and r["country_code"] not in known})
            if unknown:
                raise CountryCodeError(f"country code not in the country list (raw.countries) for "
                                       f"{_listed(unknown)}. Nothing was loaded.")
            conn.execute(sql.SQL("create temp table {} (like {} including defaults) on commit drop").format(
                tmp, target))
            with conn.cursor().copy(sql.SQL("copy {} ({}) from stdin with (format csv)").format(tmp, cols)) as cp:
                cp.write(_csv(rows, COLUMNS))
            updates = sql.SQL(", ").join(sql.SQL("{} = excluded.{}").format(sql.Identifier(c), sql.Identifier(c))
                                         for c in (*COLUMNS, "_loaded_at") if c != "dish_id")
            conn.execute(sql.SQL("insert into {} ({}, _loaded_at) select {}, now() from {} "
                                 "on conflict (dish_id) do update set {}").format(target, cols, cols, tmp, updates))
            return {QUALIFIED: conn.execute(sql.SQL("select count(*) from {}").format(target)).fetchone()[0]}
    except psycopg.Error as e:
        reason = e.diag.message_primary or (str(e).splitlines() or [type(e).__name__])[0]
        raise CountryCodeError(f"load refused and rolled back, raw keeps the previous load: {reason}") from e
