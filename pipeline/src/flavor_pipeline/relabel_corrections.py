"""Corrections of delivered relabel rows (#355, docs/features/11-data-model.md AC-11-60 [safety]).

`data/seed/relabel_corrections.json` (versioned) holds one entry per dish id: an optional corrected `canonical_name`
and `variant_label`, an optional `merged_into` (the row leaves staging, so the next publish leaves it out of
`public.dishes`; raw keeps every delivered row), and the `reason` and `issue`. `flavor-pipeline load` checks the file
(`load_corrections`, before anything is written) and upserts it into `raw.relabel_corrections`; dbt applies it in
`stg_relabel__dishes` to the dish ids the current relabel has.

`removed_dish_user_rows(url)` is the read-only pre-check of the live step (AC-11-60 Owner gates): for every dish id a
correction merges away, the rows of each `public` table outside the catalog tables that still name it. `flavor-pipeline
all` and `publish` run it before publishing and stop without publishing when it returns anything.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

from flavor_pipeline.database import REPO_ROOT

CORRECTIONS_PATH = REPO_ROOT / "data" / "seed" / "relabel_corrections.json"
TABLE = "relabel_corrections"
FIELDS = ("canonical_name", "variant_label", "merged_into")
ENTRY_KEYS = frozenset(("dish_id", *FIELDS, "reason", "issue"))
# the published catalog tables (publish.MART_OF): they are rebuilt by publish, so a removed dish leaves them with it
CATALOG_TABLES = ("places", "region_priors", "dishes", "dish_dietary", "dish_ingredients", "dish_aliases",
                  "dish_search_names", "dish_external_refs")


class CorrectionsError(ValueError):
    """The corrections file is refused; nothing is written."""


@dataclass(frozen=True)
class Correction:
    dish_id: str
    canonical_name: str | None
    variant_label: str | None
    merged_into: str | None
    reason: str
    issue: str

    def row(self) -> tuple[str, str | None, str | None, str | None, str, str]:
        return (self.dish_id, self.canonical_name, self.variant_label, self.merged_into, self.reason, self.issue)


def _text(entry: dict, key: str, where: str, *, required: bool) -> str | None:
    v = entry.get(key)
    if v is None and not required:
        return None
    if not isinstance(v, str) or not v.strip():
        need = "a non-blank text" if required else "absent or a non-blank text"
        raise CorrectionsError(f"{where}: `{key}` must be {need}")
    if v != v.strip():
        raise CorrectionsError(f"{where}: `{key}` has leading or trailing spaces")
    return v


def load_corrections(path: Path = CORRECTIONS_PATH) -> tuple[Correction, ...]:
    """The entries of the corrections file. Raises CorrectionsError (a ValueError) unless the file is valid JSON, an
    object with a non-blank `version` and one list of entries, and every entry has a non-blank `dish_id` (one entry
    per dish id), at least one of `canonical_name`, `variant_label`, `merged_into` (each, when present, a non-blank
    text), a non-blank `reason` and `issue`, no other key, and does not merge a dish into itself."""
    path = Path(path)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as e:
        raise CorrectionsError(f"relabel corrections file {path}: {e}") from e
    if not isinstance(data, dict):
        raise CorrectionsError(f"{path.name}: the file must be a JSON object with `version` and a list of entries")
    version = data.get("version")
    if not isinstance(version, str) or not version.strip():
        raise CorrectionsError(f"{path.name}: `version` must be a non-blank text")
    lists = [v for v in data.values() if isinstance(v, list)]
    if len(lists) != 1:
        raise CorrectionsError(f"{path.name}: the file must hold exactly one list of entries")
    out: list[Correction] = []
    seen: set[str] = set()
    for i, e in enumerate(lists[0]):
        if not isinstance(e, dict):
            raise CorrectionsError(f"{path.name}: entry {i} is not an object")
        where = f"{path.name}: entry {i}"
        extra = sorted(set(e) - ENTRY_KEYS)
        if extra:
            raise CorrectionsError(f"{where}: unknown key(s) {', '.join(extra)}")
        dish_id = _text(e, "dish_id", where, required=True)
        assert dish_id is not None
        where = f"{path.name}: entry {dish_id!r}"
        if dish_id in seen:
            raise CorrectionsError(f"{where} appears twice (one entry per dish id)")
        seen.add(dish_id)
        name, label, merged = (_text(e, k, where, required=False) for k in FIELDS)
        if name is None and label is None and merged is None:
            raise CorrectionsError(f"{where} sets none of {', '.join(FIELDS)}")
        if merged == dish_id:
            raise CorrectionsError(f"{where} merges the dish into itself")
        reason = _text(e, "reason", where, required=True)
        issue = _text(e, "issue", where, required=True)
        assert reason is not None and issue is not None
        out.append(Correction(dish_id, name, label, merged, reason, issue))
    return tuple(out)


def removed_dish_ids(path: Path = CORRECTIONS_PATH) -> list[str]:
    """The dish ids the corrections file merges away (sorted)."""
    return sorted(c.dish_id for c in load_corrections(path) if c.merged_into)


def removed_dish_user_rows(url: str, path: Path = CORRECTIONS_PATH) -> dict[str, int]:
    """AC-11-60 Owner gates (read-only pre-check): `schema.table` -> the number of rows naming a dish id a correction
    merges away, for every `public` base table outside the catalog tables with a dish id or version id column (a text
    column named `dish_id`, `version_id` or ending in `_dish_id` / `_version_id`, or a text array of such ids) or a
    jsonb column holding a `dish_id` / `version_id` key at any depth (e.g. `today_sessions.picks`); only tables with
    a count above 0. The removed ids come from the corrections file (so the check answers before the migration and
    before the load), plus any already in raw.relabel_corrections. Runs in a read-only transaction, writes nothing."""
    import psycopg
    from psycopg import sql

    with psycopg.connect(url) as conn:
        conn.read_only = True
        removed = set(removed_dish_ids(path))
        if conn.execute("select to_regclass('raw.relabel_corrections')").fetchone()[0] is not None:  # type: ignore[index]
            removed |= {r[0] for r in conn.execute(
                "select dish_id from raw.relabel_corrections where merged_into is not null")}
        if not removed:
            return {}
        out = _count_user_rows(conn, sorted(removed), sql)
        conn.rollback()
    return out


# a jsonb value names a removed id when a `dish_id` or `version_id` key at any depth holds it
_JSONB_NAMES = ("exists (select 1 from unnest(%(ids)s::text[]) as i(id) where jsonb_path_exists({}, "
                "'$.** ? (@.dish_id == $id || @.version_id == $id)', jsonb_build_object('id', i.id)))")


def _count_user_rows(conn, removed: list[str], sql) -> dict[str, int]:
    """`public.table` -> rows naming a removed id, over the id columns and jsonb columns of the non-catalog tables."""
    cols = conn.execute(
        """select c.table_name, c.column_name,
                  case when c.data_type = 'ARRAY' then 'array' when c.data_type = 'jsonb' then 'jsonb'
                       else 'text' end as kind
             from information_schema.columns as c
             join information_schema.tables as t
               on t.table_schema = c.table_schema and t.table_name = c.table_name
            where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
              and (c.data_type = 'jsonb'
                   or ((c.column_name in ('dish_id', 'version_id')
                        or c.column_name like '%%\\_dish\\_id' or c.column_name like '%%\\_version\\_id'
                        or c.column_name in ('dish_ids', 'version_ids')
                        or c.column_name like '%%\\_dish\\_ids' or c.column_name like '%%\\_version\\_ids')
                       and (c.data_type = 'text' or (c.data_type = 'ARRAY' and c.udt_name = '_text'))))
              and c.table_name <> all(%s)
            order by c.table_name, c.column_name""", (list(CATALOG_TABLES),)).fetchall()
    by_table: dict[str, list[tuple[str, str]]] = {}
    for table, column, kind in cols:
        by_table.setdefault(table, []).append((column, kind))
    tests = {"array": "{} && %(ids)s::text[]", "text": "{} = any(%(ids)s::text[])", "jsonb": _JSONB_NAMES}
    out: dict[str, int] = {}
    for table, columns in by_table.items():
        cond = sql.SQL(" or ").join(sql.SQL(tests[kind]).format(sql.Identifier(column)) for column, kind in columns)
        n = conn.execute(sql.SQL("select count(*) from {} where {}").format(
            sql.Identifier("public", table), cond), {"ids": removed}).fetchone()[0]  # type: ignore[index]
        if n:
            out[f"public.{table}"] = int(n)
    return out
