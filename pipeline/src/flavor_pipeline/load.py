"""Load every staging CSV into its `raw.*` table: truncate + COPY, all in one transaction.

Before touching the database every file is checked (present, header = expected columns) and its data rows are
counted. After each COPY the table is counted again; any difference aborts the whole load, so the raw schema
always holds one complete, consistent run (or the previous one).

The ingredient lexicon (data/seed/ingredient_lexicon.json) is validated first as well and loaded into
`raw.ingredient_lexicon` in the same transaction, with the same row-count check.
"""

import csv
import logging
from dataclasses import dataclass
from pathlib import Path

import psycopg
from psycopg import sql

from flavor_pipeline import composition_draft, native_draft, origins, search_names
from flavor_pipeline import lexicon as lx
from flavor_pipeline.label import dietary as llm_dietary
from flavor_pipeline.match import CANDIDATE_COLUMNS
from flavor_pipeline.match import native as wd_native
from flavor_pipeline.run import COUNTRY_COLUMNS, LABEL_COLUMNS, OUT
from flavor_pipeline.staging import catalog as st_catalog
from flavor_pipeline.staging import wikidata as st_wd
from flavor_pipeline.staging import worldcuisines as st_wc

log = logging.getLogger(__name__)

SCHEMA = "raw"


@dataclass(frozen=True)
class Table:
    table: str
    csv: str
    columns: tuple[str, ...]

    @property
    def qualified(self) -> str:
        return f"{SCHEMA}.{self.table}"


# Load order does not matter (raw has no foreign keys; dbt tests the relationships).
TABLES: tuple[Table, ...] = (
    Table("catalog_dishes", OUT["catalog"], tuple(st_catalog.COLUMNS)),
    Table("catalog_rejects", OUT["catalog_rejects"], tuple(st_catalog.REJECT_COLUMNS)),
    Table("wc_dishes", OUT["wc"], tuple(st_wc.COLUMNS)),
    Table("wc_aliases", OUT["wc_aliases"], tuple(st_wc.ALIAS_COLUMNS)),
    Table("wd_items", OUT["wd"], tuple(st_wd.COLUMNS)),
    Table("wd_aliases", OUT["wd_aliases"], tuple(st_wd.ALIAS_COLUMNS)),
    Table("wd_dropped", OUT["wd_dropped"], tuple(st_wd.DROPPED_COLUMNS)),
    Table("countries", OUT["countries"], tuple(COUNTRY_COLUMNS)),
    Table("country_label_map", OUT["country_labels"], tuple(LABEL_COLUMNS)),
    Table("external_match_candidates", OUT["match_candidates"], tuple(CANDIDATE_COLUMNS)),
    Table("wd_native_labels", OUT["wd_native_labels"], tuple(wd_native.COLUMNS)),
    Table("wd_native_altlabels", OUT["wd_native_altlabels"], tuple(wd_native.COLUMNS)),
    Table("native_name_drafts", OUT["native_name_drafts"], tuple(native_draft.DRAFT_COLUMNS)),
    Table("search_name_forms", OUT["search_name_forms"], tuple(search_names.FORM_COLUMNS)),
    Table("dietary_llm_labels", OUT["dietary_llm_labels"], tuple(llm_dietary.LOAD_COLUMNS)),
    Table("dish_origins", OUT["dish_origins"], tuple(origins.STAGING_COLUMNS)),
    Table("composition_draft_approvals", OUT["composition_draft_approvals"],
          tuple(composition_draft.APPROVAL_COLUMNS)),
)
LEXICON_TABLE = "ingredient_lexicon"
LEXICON_COLUMNS = ("lexicon_version", "kind", "key", "term", "source")


class LoadError(RuntimeError):
    pass


def count_csv_rows(path: Path) -> int:
    """Data rows (header excluded); a quoted cell may span several lines."""
    with path.open(newline="", encoding="utf-8") as f:
        r = csv.reader(f)
        next(r, None)
        return sum(1 for _ in r)


def check_staging(staging_dir: Path) -> dict[str, int]:
    """Every file present with the expected header. Returns {qualified table: CSV data rows}."""
    counts: dict[str, int] = {}
    for t in TABLES:
        p = staging_dir / t.csv
        if not p.exists():
            raise LoadError(f"{p} not found: run `flavor-pipeline run` (or `stage`) first, or point "
                            "--staging-dir / FH_STAGING_DIR at a staging folder")
        with p.open(newline="", encoding="utf-8") as f:
            header = next(csv.reader(f), [])
        if tuple(header) != t.columns:
            raise LoadError(f"{p.name}: header does not match {t.qualified}.\n  file:     {header}\n"
                            f"  expected: {list(t.columns)}")
        counts[t.qualified] = count_csv_rows(p)
    return counts


def load(url: str, staging_dir: Path, lexicon_path: Path = lx.LEXICON_PATH) -> dict[str, int]:
    """Replace the contents of every raw table with its staging CSV, and raw.ingredient_lexicon with the
    lexicon file. Returns rows per table."""
    expected = check_staging(staging_dir)
    try:
        lex_rows = lx.rows(lx.load_lexicon(lexicon_path))
    except lx.LexiconError as e:
        raise LoadError(str(e)) from e
    lex_table = f"{SCHEMA}.{LEXICON_TABLE}"
    loaded: dict[str, int] = {}
    with psycopg.connect(url) as conn:  # one transaction: commit on success, rollback on any error
        step = "truncate raw tables"
        try:
            conn.execute(sql.SQL("truncate {}").format(
                sql.SQL(", ").join(sql.Identifier(SCHEMA, t.table) for t in TABLES)))
            for t in TABLES:
                step = f"{t.qualified} from {t.csv}"
                copy_sql = sql.SQL("copy {} ({}) from stdin with (format csv, header match)").format(
                    sql.Identifier(SCHEMA, t.table), sql.SQL(", ").join(map(sql.Identifier, t.columns)))
                with conn.cursor() as cur:
                    with cur.copy(copy_sql) as cp, (staging_dir / t.csv).open("rb") as f:
                        while chunk := f.read(1 << 16):
                            cp.write(chunk)
                    n = cur.execute(sql.SQL("select count(*) from {}").format(
                        sql.Identifier(SCHEMA, t.table))).fetchone()[0]  # type: ignore[index]
                if n != expected[t.qualified]:
                    raise LoadError(f"row count mismatch for {t.qualified}: CSV {t.csv} has "
                                    f"{expected[t.qualified]} data rows, table has {n}. Nothing was loaded.")
                loaded[t.qualified] = n
                log.debug("loaded %s: %d rows", t.qualified, n)
            step = f"{lex_table} from {lexicon_path}"
            conn.execute(sql.SQL("truncate {}").format(sql.Identifier(SCHEMA, LEXICON_TABLE)))
            with conn.cursor() as cur:
                with cur.copy(sql.SQL("copy {} ({}) from stdin").format(
                        sql.Identifier(SCHEMA, LEXICON_TABLE),
                        sql.SQL(", ").join(map(sql.Identifier, LEXICON_COLUMNS)))) as cp:
                    for r in lex_rows:
                        cp.write_row((r.version, r.kind, r.key, r.term, r.source))
                n = cur.execute(sql.SQL("select count(*) from {}").format(
                    sql.Identifier(SCHEMA, LEXICON_TABLE))).fetchone()[0]  # type: ignore[index]
            if n != len(lex_rows):
                raise LoadError(f"row count mismatch for {lex_table}: lexicon has {len(lex_rows)} terms, "
                                f"table has {n}. Nothing was loaded.")
            loaded[lex_table] = n
        except psycopg.Error as e:
            raise LoadError(f"load failed and was rolled back ({step}): {e}") from e
    return loaded
