"""Load popularity and the China home tier (pop-v1) into raw.dish_popularity (#259). Load only: nothing is computed.

The research session delivers `dish_popularity.csv` outside the repo with a sha256 manifest (`<sha256>  <path>`
lines, paths relative to the **manifest's own folder**; entries for other files, `../` paths included, are
ignored). `flavor-pipeline load-popularity` takes the CSV and the manifest as path arguments. Every file check runs
before the database is touched (`check_file`):

1. no path git would commit (inside the repo and not git-ignored): raw popularity files are never committed;
2. the CSV is listed in the manifest and its sha256 matches, before a single row is read;
3. the header has every loaded column (`LOADED`, the delivered names);
4. one row per dish id; pop_global and pop_home_CN are numbers in [0, 1] (refused, never clamped; an empty
   pop_global is refused: no data is written as 0.05 with pop_source `none`); pop_home_CN and its source are both
   empty or both set; pop_source and china_tier are in their enums; computed_at is an ISO date.

Then `load_popularity` refuses dish ids that are neither catalog dishes (raw.catalog_dishes) nor relabelled dishes
(raw.relabel_dishes) and upserts the rows by dish_id in one transaction: loading one file twice changes nothing, a
later file replaces the values of the dishes it lists and never deletes a row it lacks, and a refused file keeps
the previous load. The table's own checks (supabase/migrations/20261225100000_popularity.sql) enforce the same
ranges, enums and paired nulls.

Only the seven fields and the join key reach the database. p_eaten_owner (one tester's personal value, AC-12-09),
xcf_recipes, the Wikidata id, sitelinks, the pv60d_* columns, match_via and breadth are never sent, and a file
without them is still a valid delivery. Popularity is a ranking input only: it touches no dietary data. Placement
in the catalog (no data -> 0.05 / none, versions inheriting their concept, home fields for dishes of China only)
is dbt's job (stg_popularity__dishes, dim_dish).
"""

import csv
import datetime as dt
import hashlib
from decimal import Decimal, InvalidOperation
from pathlib import Path

import psycopg
from psycopg import sql

from flavor_pipeline.relabel import _committable, _csv

SCHEMA = "raw"
TABLE = "dish_popularity"
QUALIFIED = f"{SCHEMA}.{TABLE}"
# delivered column -> raw table column, in table order (Postgres folds pop_home_CN to lower case)
LOADED: dict[str, str] = {
    "dish_id": "dish_id",
    "pop_global": "pop_global",
    "pop_source": "pop_source",
    "pop_home_CN": "pop_home_cn",
    "pop_home_CN_source": "pop_home_cn_source",
    "china_tier": "china_tier",
    "version": "version",
    "computed_at": "computed_at",
}
POP_SOURCES = ("wikimedia", "wikimedia_parent_x0.8", "none")
CHINA_TIERS = ("everyday", "well_known", "regional", "rare")
MAX_LISTED = 20  # dish ids named in one refusal


class PopularityError(RuntimeError):
    pass


def _manifest(path: Path) -> dict[Path, str]:
    """{resolved file path: sha256} from `<sha256>  <path>` lines, paths relative to the manifest's own folder;
    `*` (binary mode) is accepted, blank lines are skipped."""
    base = path.parent
    out: dict[Path, str] = {}
    for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        parts = line.strip().split(None, 1)
        if len(parts) != 2 or len(parts[0]) != 64:
            raise PopularityError(f"{path.name}: line {n} is not `<sha256>  <path>`")
        out[(base / parts[1].lstrip("*")).resolve()] = parts[0].lower()
    return out


def _check_sha256(file: Path, manifest: Path) -> None:
    entries = _manifest(manifest)
    want = entries.get(file.resolve())
    if want is None:
        by_name = [h for p, h in entries.items() if p.name == file.name]
        if len(by_name) != 1:
            raise PopularityError(f"{file.name} is not listed in the manifest {manifest.name}: refusing to load it")
        want = by_name[0]  # the CSV was moved away from the manifest's folder: match by file name
    got = hashlib.sha256(file.read_bytes()).hexdigest()
    if got != want:
        raise PopularityError(f"{file.name}: sha256 {got} does not match the manifest ({want}); the file changed "
                              "after delivery or the manifest is wrong. Nothing was loaded.")


def _score(dish_id: str, column: str, value: str, *, required: bool) -> str | None:
    """The value as written when it is a number in [0, 1]; None when empty and allowed. Never clamps."""
    text = value.strip()
    if text == "":
        if required:
            raise PopularityError(f"dish id {dish_id}: {column} is empty; no data is written as 0.05 with "
                                  "pop_source none")
        return None
    try:
        number = Decimal(text)
    except InvalidOperation:
        raise PopularityError(f"dish id {dish_id}: {column} {text!r} is not a number") from None
    if not number.is_finite() or not (0 <= number <= 1):
        raise PopularityError(f"dish id {dish_id}: {column} {text!r} is outside [0, 1]; refused, never truncated")
    return text


def _blank(value: str | None) -> str | None:
    return None if value is None or value.strip() == "" else value.strip()


def _check_row(r: dict[str, str]) -> dict[str, str | None]:
    dish_id = r["dish_id"]
    out: dict[str, str | None] = {
        "dish_id": dish_id,
        "pop_global": _score(dish_id, "pop_global", r["pop_global"], required=True),
        "pop_source": _blank(r["pop_source"]),
        "pop_home_cn": _score(dish_id, "pop_home_CN", r["pop_home_CN"], required=False),
        "pop_home_cn_source": _blank(r["pop_home_CN_source"]),
        "china_tier": _blank(r["china_tier"]),
        "version": _blank(r["version"]),
        "computed_at": _blank(r["computed_at"]),
    }
    if out["pop_source"] not in POP_SOURCES:
        raise PopularityError(f"dish id {dish_id}: pop_source {r['pop_source']!r} is not one of "
                              f"{', '.join(POP_SOURCES)}")
    if (out["pop_home_cn"] is None) != (out["pop_home_cn_source"] is None):
        raise PopularityError(f"dish id {dish_id}: pop_home_CN and pop_home_CN_source must be both empty or both "
                              "set")
    if out["china_tier"] is not None and out["china_tier"] not in CHINA_TIERS:
        raise PopularityError(f"dish id {dish_id}: china_tier {r['china_tier']!r} is not one of "
                              f"{', '.join(CHINA_TIERS)}")
    if out["version"] is None:
        raise PopularityError(f"dish id {dish_id}: version is empty")
    try:
        dt.datetime.fromisoformat(out["computed_at"] or "")  # a date or a date and time; stored as the date
    except ValueError:
        raise PopularityError(f"dish id {dish_id}: computed_at {r['computed_at']!r} is not an ISO date") from None
    return out


def _read_file(csv_path: Path, manifest: Path) -> list[dict[str, str | None]]:
    csv_path, manifest = Path(csv_path), Path(manifest)
    for p in (csv_path, manifest):
        if _committable(p):
            raise PopularityError(f"{p} is inside the repo and not git-ignored, so git would commit it: raw "
                                  "popularity files stay outside the repo (pass a path outside it)")
        if not p.is_file():
            raise PopularityError(f"{p} not found")
    _check_sha256(csv_path, manifest)
    with csv_path.open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        header = reader.fieldnames or []
        missing = [c for c in LOADED if c not in header]
        if missing:
            raise PopularityError(f"{csv_path.name}: missing column(s) {', '.join(missing)} the load needs")
        rows = list(reader)
    seen: set[str] = set()
    out = []
    for r in rows:
        dish_id = (r["dish_id"] or "").strip()
        if not dish_id:
            raise PopularityError(f"{csv_path.name}: a row has no dish_id")
        if dish_id in seen:
            raise PopularityError(f"{csv_path.name}: more than one row for dish id {dish_id}; the file must have "
                                  "exactly one row per dish id")
        seen.add(dish_id)
        out.append(_check_row({**r, "dish_id": dish_id}))
    return out


def check_file(csv_path: Path, manifest: Path) -> dict[str, int]:
    """Every file check, no database. Returns {"raw.dish_popularity": data rows in the file}."""
    return {QUALIFIED: len(_read_file(csv_path, manifest))}


def _unknown_ids(conn: psycopg.Connection, ids: list[str]) -> list[str]:
    return [r[0] for r in conn.execute(
        "select i from unnest(%s::text[]) as i "
        "where not exists (select 1 from raw.catalog_dishes c where c.dish_id = i) "
        "and not exists (select 1 from raw.relabel_dishes r where r.dish_id = i) "
        "order by i", (ids,)).fetchall()]


def load_popularity(url: str, csv_path: Path, manifest: Path) -> dict[str, int]:
    """Check the file, then upsert raw.dish_popularity by dish_id in one transaction.
    Returns {"raw.dish_popularity": rows in the table}."""
    rows = _read_file(csv_path, manifest)
    columns = tuple(LOADED.values())
    target = sql.Identifier(SCHEMA, TABLE)
    tmp = sql.Identifier(f"_load_{TABLE}")
    cols = sql.SQL(", ").join(map(sql.Identifier, columns))
    try:
        with psycopg.connect(url) as conn:  # one transaction: commit on success, rollback on any error
            unknown = _unknown_ids(conn, [r["dish_id"] for r in rows])
            if unknown:
                listed = ", ".join(unknown[:MAX_LISTED]) + (" ..." if len(unknown) > MAX_LISTED else "")
                raise PopularityError(f"{len(unknown)} dish id(s) are neither catalog nor relabelled dishes: "
                                      f"{listed}. Nothing was loaded.")
            conn.execute(sql.SQL("create temp table {} (like {} including defaults) on commit drop").format(
                tmp, target))
            with conn.cursor().copy(sql.SQL("copy {} ({}) from stdin with (format csv)").format(tmp, cols)) as cp:
                cp.write(_csv(rows, columns))
            updates = sql.SQL(", ").join(sql.SQL("{} = excluded.{}").format(sql.Identifier(c), sql.Identifier(c))
                                         for c in (*columns, "_loaded_at") if c != "dish_id")
            conn.execute(sql.SQL("insert into {} ({}, _loaded_at) select {}, now() from {} "
                                 "on conflict (dish_id) do update set {}").format(target, cols, cols, tmp, updates))
            return {QUALIFIED: conn.execute(sql.SQL("select count(*) from {}").format(target)).fetchone()[0]}
    except psycopg.Error as e:
        # the primary message only (constraint or type), never the failing row
        reason = e.diag.message_primary or (str(e).splitlines() or [type(e).__name__])[0]
        raise PopularityError(f"load refused and rolled back, raw keeps the previous load: {reason}") from e
