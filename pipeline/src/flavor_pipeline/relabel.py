"""Load the relabelled catalog (rubric v2.3 + v2.4) into raw.relabel_dishes and raw.relabel_flavour_sources (#258).

The research session delivers staged CSVs outside the repo with a sha256 manifest (`<sha256>  full_v24/<file>`
lines, paths relative to the manifest folder's parent). `flavor-pipeline load-relabel` takes the three paths as
arguments. Every file check runs before the database is touched (`check_files`):

1. no path git would commit (inside the repo and not git-ignored): raw relabel files are never committed;
2. each CSV is listed in the manifest and its sha256 matches, before a single row is read;
3. the header has every column the raw table takes (the frozen field list and its provenance);
4. exactly one row per dish id in each file (AC-11-50); rubric_version is `v2.3` or `v2.4`, exactly (AC-11-46).

Then `load_relabel` copies the rows in one transaction, upserting by (dish_id, rubric_version): a run stopped
part-way is resumed by loading again, and loading one file twice changes nothing (AC-11-46). Types, enums and
ranges are the raw tables' constraints (supabase/migrations/20261224200000_relabel_catalog.sql); a bad value rolls
the whole load back, so raw keeps the previous load. The audit columns (`v23_*`, `changed_fields_v24`,
`selection_v24`) and every other delivered column the table does not take are never sent to the database.

Nothing here touches dietary data (AC-11-43): the relabel's flavour_grammar is stored for reference and display
only. Which rubric version the catalog uses, and how dishes new after the load are hidden by default (AC-11-49),
is decided in dbt (stg_relabel__dishes, stg_catalog__dishes).
"""

import csv
import hashlib
import io
import shutil
import subprocess
from pathlib import Path

import psycopg
from psycopg import sql

from flavor_pipeline import countries
from flavor_pipeline.database import REPO_ROOT
from flavor_pipeline.normalize import key, norm
from flavor_pipeline.staging.catalog import DIMS

SCHEMA = "raw"
DISHES_TABLE = "relabel_dishes"
SOURCES_TABLE = "relabel_flavour_sources"
ACCEPTED_RUBRICS = ("v2.3", "v2.4")

FLAVOUR_SOURCES = ("citrusy", "fruity", "herbal", "roasted_smoky", "spicy_warm", "nutty", "mushroom", "caramel",
                   "cheesy", "dairy_cream", "coconut", "numbing", "marine", "fermented_bean", "pickled",
                   "pungent_funk")
# Delivered columns raw.relabel_dishes takes, in table order; every other delivered column is dropped.
DISH_COLUMNS: tuple[str, ...] = (
    "dish_id", "concept_id", "canonical_name", "variant_label", "version_note", "is_common_version",
    "meal_eligible", "region", "subregion", "meal_role", *DIMS,
    "pattern", "sauce_amount", "sauce_thickness", "carrier", "crisp_element", "crisp_strength", "main_ingredient",
    "main_seasoned", "eat_format", "numbing", "funk_type", "eaten_with",
    "special_equipment", "make_time_min", "home_make_difficulty", "needs_advance_prep", "eat_out_us",
    "flavour_grammar",
    "rubric_version", "instruction_sha256", "model_id", "run_id", "labelled_at", "conf", "human_edited",
)
# Derived here with the catalog staging's rules, for dishes new after the load (flavor_pipeline/staging/catalog.py).
DERIVED_COLUMNS: tuple[str, ...] = ("name_norm", "name_key", "country_code")
SOURCE_COLUMNS: tuple[str, ...] = ("dish_id", *FLAVOUR_SOURCES, "rubric_version", "run_id")
KEY = ("dish_id", "rubric_version")


class RelabelError(RuntimeError):
    pass


def _committable(path: Path) -> bool:
    """True when git would commit the file: inside the repo and not git-ignored (a tracked file never is)."""
    p = path.resolve()
    root = REPO_ROOT.resolve()
    if not p.is_relative_to(root):
        return False
    git = shutil.which("git")
    if git is None:  # cannot ask git: inside the repo counts as committable
        return True
    done = subprocess.run([git, "check-ignore", "-q", "--", str(p)], cwd=root,  # noqa: S603  fixed executable
                          capture_output=True, check=False)
    return done.returncode != 0


def _manifest(path: Path) -> dict[Path, str]:
    """{resolved file path: sha256} from `<sha256>  <path>` lines; paths are relative to the manifest folder's
    parent (the delivery's layout), `*` (binary mode) is accepted, blank lines are skipped."""
    base = path.parent.parent
    out: dict[Path, str] = {}
    for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        parts = line.strip().split(None, 1)
        if len(parts) != 2 or len(parts[0]) != 64:
            raise RelabelError(f"{path.name}: line {n} is not `<sha256>  <path>`")
        out[(base / parts[1].lstrip("*")).resolve()] = parts[0].lower()
    return out


def _expected_sha256(file: Path, entries: dict[Path, str], manifest: Path) -> str:
    resolved = file.resolve()
    if resolved in entries:
        return entries[resolved]
    by_name = [h for p, h in entries.items() if p.name == file.name]
    if len(by_name) == 1:  # the CSV was moved away from the manifest's folder: match by file name
        return by_name[0]
    raise RelabelError(f"{file.name} is not listed in the manifest {manifest.name}: refusing to load it")


def _read(path: Path, required: tuple[str, ...]) -> list[dict[str, str]]:
    with path.open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        header = reader.fieldnames or []
        missing = [c for c in required if c not in header]
        if missing:
            raise RelabelError(f"{path.name}: missing column(s) {', '.join(missing)} of the frozen field list")
        return list(reader)


def _check_rows(path: Path, rows: list[dict[str, str]]) -> None:
    seen: set[str] = set()
    for r in rows:
        dish_id = r["dish_id"]
        if dish_id in seen:
            raise RelabelError(f"{path.name}: more than one row for dish id {dish_id}; the delivered file must "
                               "have exactly one row per dish id (AC-11-50)")
        seen.add(dish_id)
        if r["rubric_version"] not in ACCEPTED_RUBRICS:
            raise RelabelError(f"{path.name}: dish id {dish_id} has rubric_version {r['rubric_version']!r}; only "
                               f"{' and '.join(ACCEPTED_RUBRICS)} are accepted")


def _read_files(dishes: Path, sources: Path, manifest: Path
                ) -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    dishes, sources, manifest = Path(dishes), Path(sources), Path(manifest)
    for p in (dishes, sources, manifest):
        if _committable(p):
            raise RelabelError(f"{p} is inside the repo and not git-ignored, so git would commit it: raw relabel "
                               "files stay outside the repo (pass a path outside it)")
        if not p.is_file():
            raise RelabelError(f"{p} not found")
    entries = _manifest(manifest)
    for p in (dishes, sources):
        want = _expected_sha256(p, entries, manifest)
        got = hashlib.sha256(p.read_bytes()).hexdigest()
        if got != want:
            raise RelabelError(f"{p.name}: sha256 {got} does not match the manifest ({want}); the file changed "
                               "after delivery or the manifest is wrong. Nothing was loaded.")
    dish_rows = _read(dishes, DISH_COLUMNS)
    source_rows = _read(sources, SOURCE_COLUMNS)
    _check_rows(dishes, dish_rows)
    _check_rows(sources, source_rows)
    return dish_rows, source_rows


def check_files(dishes: Path, sources: Path, manifest: Path) -> dict[str, int]:
    """Every file check, no database. Returns {qualified raw table: data rows in its file}."""
    d, s = _read_files(dishes, sources, manifest)
    return {f"{SCHEMA}.{DISHES_TABLE}": len(d), f"{SCHEMA}.{SOURCES_TABLE}": len(s)}


def _country_code(row: dict[str, str]) -> str | None:
    """The subregion if it is a country (Taiwan, Hong Kong), else the region (catalog rule: region as a country)."""
    return countries.to_iso(row.get("subregion")) or countries.to_iso(row.get("region"))


def _csv(rows: list[dict[str, str | None]], columns: tuple[str, ...]) -> str:
    """CSV for COPY: an empty cell is written unquoted, so it arrives as NULL."""
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    for r in rows:
        w.writerow(["" if r[c] is None else r[c] for c in columns])
    return buf.getvalue()


def _upsert(conn: psycopg.Connection, table: str, columns: tuple[str, ...], data: str) -> None:
    tmp = sql.Identifier(f"_load_{table}")
    target = sql.Identifier(SCHEMA, table)
    cols = sql.SQL(", ").join(map(sql.Identifier, columns))
    conn.execute(sql.SQL("create temp table {} (like {} including defaults) on commit drop").format(tmp, target))
    with conn.cursor().copy(sql.SQL("copy {} ({}) from stdin with (format csv)").format(tmp, cols)) as cp:
        cp.write(data)
    updates = sql.SQL(", ").join(
        sql.SQL("{} = excluded.{}").format(sql.Identifier(c), sql.Identifier(c))
        for c in (*columns, "_loaded_at") if c not in KEY)
    conn.execute(sql.SQL("insert into {} ({}, _loaded_at) select {}, now() from {} on conflict ({}) do update set {}")
                 .format(target, cols, cols, tmp, sql.SQL(", ").join(map(sql.Identifier, KEY)), updates))


def load_relabel(url: str, dishes: Path, sources: Path, manifest: Path) -> dict[str, int]:
    """Check the files, then upsert both raw tables in one transaction. Returns {qualified table: rows in it}."""
    dish_rows, source_rows = _read_files(dishes, sources, manifest)
    for r in dish_rows:
        r["name_norm"], r["name_key"] = norm(r["canonical_name"]), key(r["canonical_name"])
        r["country_code"] = _country_code(r)
    try:
        with psycopg.connect(url) as conn:  # one transaction: commit on success, rollback on any error
            _upsert(conn, DISHES_TABLE, (*DISH_COLUMNS, *DERIVED_COLUMNS), _csv(dish_rows, (*DISH_COLUMNS,
                                                                                            *DERIVED_COLUMNS)))
            _upsert(conn, SOURCES_TABLE, SOURCE_COLUMNS, _csv(source_rows, SOURCE_COLUMNS))
            return {f"{SCHEMA}.{t}": conn.execute(sql.SQL("select count(*) from {}").format(
                sql.Identifier(SCHEMA, t))).fetchone()[0] for t in (DISHES_TABLE, SOURCES_TABLE)}
    except psycopg.Error as e:
        # the primary message only (constraint or type), never the failing row (AC-11-51: no data rows reported)
        reason = e.diag.message_primary or (str(e).splitlines() or [type(e).__name__])[0]
        raise RelabelError(f"load refused and rolled back, raw keeps the previous load: {reason}") from e


def new_dish_count(url: str) -> int:
    """Dish ids in the relabel tables that are not catalog dishes: they are new after the load, are published with
    `source = relabel_pending` and stay hidden from every user (13 dietary rules, all unknown; the app drops them
    from the snapshot) until their composition is reviewed (AC-11-49)."""
    with psycopg.connect(url) as conn:
        return conn.execute(sql.SQL(
            "select count(distinct r.dish_id) from {} r "
            "where not exists (select 1 from {} c where c.dish_id = r.dish_id)").format(
                sql.Identifier(SCHEMA, DISHES_TABLE), sql.Identifier(SCHEMA, "catalog_dishes"))).fetchone()[0]
