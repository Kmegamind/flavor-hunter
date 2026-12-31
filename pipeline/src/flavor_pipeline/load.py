"""Load every staging CSV into its `raw.*` table: truncate + COPY, all in one transaction.

One exception (#264, AC-11-56 [safety]): `raw.composition_draft_approvals` is append-only. Its staging rows are
inserted by (`dish_id`, `review_id`); a row already there is never overwritten and no row is ever deleted, so a run
without the spot-check approvals (an empty staging file) keeps the dishes switched by an earlier approval.
`raw.composition_owner_reviews` (#334, AC-11-67) and `raw.composition_refused_wrongs` (#390, AC-11-88, loaded first) are
append-only the same way and loaded before the approvals; before
any write, `load` stops when an expected review id has no staged verdict row (AC-11-68 Load) or a staged approval is
on a (dish, draft hash) with a `wrong` verdict (AC-11-67 Block (3)).

Before touching the database every file is checked (present, header = expected columns) and its data rows are
counted. After each COPY the table is counted again; any difference aborts the whole load, so the raw schema
always holds one complete, consistent run (or the previous one).

The ingredient lexicon (data/seed/ingredient_lexicon.json) is validated first as well and loaded into
`raw.ingredient_lexicon` in the same transaction, with the same row-count check. The draft expansion rules
(data/seed/draft_expansion_rules.json, #264, #355, AC-11-55) are written into `raw.draft_expansion_rules` by
(trigger, scope) with the only-grow load of #335 (AC-11-72 to AC-11-75: a rule's `adds` lose a name only through
`retired_adds`, and no rule is deleted), and the relabel corrections (data/seed/relabel_corrections.json, #355,
AC-11-60) into `raw.relabel_corrections` by dish_id, in the same transaction; both files are checked before
anything is written.
The native-name corrections (data/seed/native_name_corrections.json, #365, AC-11-63) refill
`raw.native_name_corrections` in the same transaction, also checked first.
"""

import csv
import logging
from dataclasses import dataclass
from pathlib import Path

import psycopg
from psycopg import sql

from flavor_pipeline import (
    composition_draft,
    native_corrections,
    native_draft,
    origins,
    relabel_corrections,
    search_names,
)
from flavor_pipeline import lexicon as lx
from flavor_pipeline.label import claude as claude_labels
from flavor_pipeline.label import dietary as llm_dietary
from flavor_pipeline.match import CANDIDATE_COLUMNS
from flavor_pipeline.match import native as wd_native
from flavor_pipeline.normalize import norm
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
    # set: append-only, insert by these key columns (a row already there is kept as it is) instead of truncate + COPY
    append_key: tuple[str, ...] | None = None
    # an older header still accepted (its missing columns are filled by `fill`, SQL assignments on the temp table)
    legacy_columns: tuple[str, ...] | None = None
    fill: str | None = None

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
    # #390 (AC-11-88 Recording): the `wrong` rows of scannable refused review files, append-only by (dish_id,
    # refused_file_sha256, marked_sha256) (unique nulls not distinct) and before the verdicts and approvals; the
    # table's trigger refuses any change of a loaded row
    Table("composition_refused_wrongs", OUT["composition_refused_wrongs"],
          tuple(composition_draft.REFUSED_WRONGS_COLUMNS),
          append_key=("dish_id", "refused_file_sha256", "marked_sha256")),
    # #334 (AC-11-67 Recording): the owner's verdicts, append-only by (dish_id, review_id) and before the approvals
    # (a key already there keeps its row and recorded_at); the table's trigger refuses any change of a loaded row
    Table("composition_owner_reviews", OUT["composition_owner_reviews"], tuple(composition_draft.VERDICT_COLUMNS),
          append_key=("dish_id", "review_id")),
    # #264 (AC-11-56): append-only by (dish_id, review_id); a file with the older 5-column header is a sheet's
    # approvals (approval_kind `sheet`, review_id = its sheet_sha256, as the 20261227410000 migration backfilled)
    Table("composition_draft_approvals", OUT["composition_draft_approvals"],
          tuple(composition_draft.APPROVAL_COLUMNS), append_key=("dish_id", "review_id"),
          legacy_columns=tuple(composition_draft.APPROVAL_COLUMNS_V1),
          fill="approval_kind = coalesce(approval_kind, 'sheet'), review_id = coalesce(review_id, sheet_sha256)"),
    # #431 (AC-11-110 Recording, Gate): the owner's verdicts on the Claude label sheet, append-only by (dish_id, rule,
    # review_id) (the table's trigger refuses any change of a loaded row), then the approved batches, append-only by
    # (label_version, rule, review_id). raw.dietary_claude_labels is not here: only `load-claude-labels` writes it,
    # so `load` never truncates it.
    Table("dietary_label_reviews", OUT["dietary_label_reviews"], tuple(claude_labels.REVIEW_COLUMNS),
          append_key=("dish_id", "rule", "review_id")),
    Table("dietary_label_batch_approvals", OUT["dietary_label_batch_approvals"],
          tuple(claude_labels.APPROVAL_COLUMNS), append_key=("label_version", "rule", "review_id")),
)
EXPANSION_TABLE = "draft_expansion_rules"
CORRECTIONS_TABLE = relabel_corrections.TABLE
LEXICON_TABLE = "ingredient_lexicon"
LEXICON_COLUMNS = ("lexicon_version", "kind", "key", "term", "source")


class LoadError(RuntimeError):
    pass


class CorrectionsLoadError(LoadError, ValueError):
    """The relabel corrections file is refused (AC-11-60): nothing is written."""


def _header(path: Path) -> tuple[str, ...]:
    with path.open(newline="", encoding="utf-8") as f:
        return tuple(next(csv.reader(f), []))


def _append(conn: psycopg.Connection, t: Table, staging_dir: Path, expected: int) -> int:
    """Append-only load: COPY the CSV into a temporary table, then insert its rows; a row whose `t.append_key`
    is already in the table is kept as it is (never overwritten) and no row is deleted. A file with the legacy
    header fills its missing columns with `t.fill` first. Returns the rows in the staging file (checked against the
    temporary table)."""
    tmp = sql.Identifier(f"_load_{t.table}")
    cols = sql.SQL(", ").join(map(sql.Identifier, t.columns))
    file_cols = sql.SQL(", ").join(map(sql.Identifier, _header(staging_dir / t.csv)))
    conn.execute(sql.SQL("create temporary table {} on commit drop as select {} from {} with no data").format(
        tmp, cols, sql.Identifier(SCHEMA, t.table)))
    with conn.cursor() as cur:
        with cur.copy(sql.SQL("copy {} ({}) from stdin with (format csv, header match)").format(tmp, file_cols)) \
                as cp, (staging_dir / t.csv).open("rb") as f:
            while chunk := f.read(1 << 16):
                cp.write(chunk)
        n = cur.execute(sql.SQL("select count(*) from {}").format(tmp)).fetchone()[0]  # type: ignore[index]
    if n != expected:
        raise LoadError(f"row count mismatch for {t.qualified}: CSV {t.csv} has {expected} data rows, "
                        f"{n} were read. Nothing was loaded.")
    if t.fill:
        conn.execute(sql.SQL("update {} set ").format(tmp) + sql.SQL(t.fill))  # type: ignore[arg-type]
    conn.execute(sql.SQL("insert into {} ({}) select {} from {} on conflict ({}) do nothing").format(
        sql.Identifier(SCHEMA, t.table), cols, cols, tmp,
        sql.SQL(", ").join(map(sql.Identifier, t.append_key or ()))))
    log.debug("appended to %s: %d staging rows", t.qualified, n)
    return n


def _grown_adds(trigger: str, scope: str, stored: list[str], rule: composition_draft.Rule,
                notes: list[str]) -> list[str]:
    """AC-11-72, AC-11-73 [safety]: S plus every name of F not already in S, minus the names of R (compared after
    `norm`; S keeps its order and its spelling, the new names of F follow in file order). Appends one log message per
    kept, retired or unknown retired name to `notes`."""
    key = f"expansion rule {trigger!r} ({scope})"
    file_names = {norm(a) for a in rule.adds}
    retired = {norm(x) for x in rule.retired_adds}
    out: list[str] = []
    for name in stored:
        if norm(name) in retired:
            notes.append(f"{key}: {name!r} retired, removed from the stored adds (AC-11-73)")
            continue
        if norm(name) not in file_names:
            notes.append(f"{key}: {name!r} kept: not in the file and not retired (AC-11-72)")
        out.append(name)
    have = {norm(name) for name in out}
    for name in rule.adds:
        if norm(name) not in have:
            out.append(name)
            have.add(norm(name))
    stored_names = {norm(name) for name in stored}
    for name in rule.retired_adds:
        if norm(name) not in stored_names:
            notes.append(f"{key}: {name!r} is a retired name not in the rule (already retired, never added or a "
                         "typo); nothing changed (AC-11-73)")
    return out


def _load_expansion_rules(conn: psycopg.Connection, path: Path) -> int:
    """#264, #355 (AC-11-55), #335 (AC-11-72 to AC-11-75) [safety]: write the seed file's rules into
    raw.draft_expansion_rules by (trigger, scope); returns the rules in the file. A stored rule's `adds` only grow:
    they become the stored names plus the file's new names, minus the file entry's `retired_adds` (`_grown_adds`); a
    stored name the file drops without retiring it is kept, with a warning. `exceptions` and `tier` are set to the
    file's values (by design: an exception is the reviewed way to narrow a rule). A file entry with no stored row is
    inserted with its `adds`. A stored row whose key is not in the file is left as it is, with a warning (removing a
    rule is a migration). After the writes every rule of the file is checked against the table (and every other row
    against what it held); any difference aborts the whole load. The warnings go to the log only."""
    rules = composition_draft.load_expansion_rules(path)
    table = sql.Identifier(SCHEMA, EXPANSION_TABLE)
    notes: list[str] = []
    with conn.cursor() as cur:
        stored = {(t, s): (list(a), list(e), tier) for t, s, a, e, tier in cur.execute(
            sql.SQL("select trigger, scope, adds, exceptions, tier from {}").format(table)).fetchall()}
        expected: dict[tuple[str, str], tuple[list[str], list[str], str | None]] = {}
        for r in rules:
            key = (r.trigger, r.scope)
            if key in stored:
                adds = _grown_adds(r.trigger, r.scope, stored[key][0], r, notes)
            else:
                adds = list(r.adds)
                notes += [f"expansion rule {r.trigger!r} ({r.scope}): {x!r} is a retired name not in the rule "
                          "(a new rule); nothing changed (AC-11-73)" for x in r.retired_adds]
            expected[key] = (adds, list(r.exceptions), r.tier)
        for t, s in sorted(set(stored) - set(expected)):
            notes.append(f"expansion rule {t!r} ({s}) kept: rule not in the file (AC-11-74)")
        cur.executemany(sql.SQL(
            "insert into {} (trigger, scope, adds, exceptions, tier) values (%s, %s, %s, %s, %s) "
            "on conflict (trigger, scope) do update set adds = excluded.adds, exceptions = excluded.exceptions, "
            "tier = excluded.tier, _loaded_at = now()").format(table),
            [(t, s, adds, exc, tier) for (t, s), (adds, exc, tier) in expected.items()])
        got = {(t, s): (a, e, tier) for t, s, a, e, tier in cur.execute(
            sql.SQL("select trigger, scope, adds, exceptions, tier from {}").format(table)).fetchall()}
    missing = [k for k, v in expected.items() if got.get(k) != v]
    changed = [k for k, v in stored.items() if k not in expected and got.get(k) != v]
    if missing or changed or set(got) != set(stored) | set(expected):
        raise LoadError(f"{SCHEMA}.{EXPANSION_TABLE} does not hold {len(missing)} rule(s) of {path.name} as the "
                        f"only-grow load expects (AC-11-72), {len(changed)} kept rule(s) changed. Nothing was loaded.")
    for msg in notes:
        log.warning(msg)
    return len(rules)


def _load_corrections(conn: psycopg.Connection, corrections: tuple[relabel_corrections.Correction, ...],
                      path: Path) -> int:
    """#355 (AC-11-60): upsert the checked corrections into raw.relabel_corrections by dish_id; returns the entries
    in the file. Every entry of the file is checked to be in the table as written."""
    table = sql.Identifier(SCHEMA, CORRECTIONS_TABLE)
    with conn.cursor() as cur:
        cur.executemany(sql.SQL(
            "insert into {} (dish_id, canonical_name, variant_label, merged_into, reason, issue) "
            "values (%s, %s, %s, %s, %s, %s) on conflict (dish_id) do update set "
            "canonical_name = excluded.canonical_name, variant_label = excluded.variant_label, "
            "merged_into = excluded.merged_into, reason = excluded.reason, issue = excluded.issue, "
            "_loaded_at = now()").format(table),
            [c.row() for c in corrections])
        got = {r[0]: tuple(r) for r in cur.execute(sql.SQL(
            "select dish_id, canonical_name, variant_label, merged_into, reason, issue from {}").format(table))}
    missing = [c.dish_id for c in corrections if got.get(c.dish_id) != c.row()]
    if missing:
        raise LoadError(f"{SCHEMA}.{CORRECTIONS_TABLE} does not hold {len(missing)} entr(y/ies) of {path.name} after "
                        "the load. Nothing was loaded.")
    return len(corrections)


def _load_native_corrections(conn: psycopg.Connection,
                             corrections: tuple[native_corrections.NativeCorrection, ...], path: Path) -> int:
    """#365 (AC-11-63): refill raw.native_name_corrections with the checked entries (the file is the only source, so
    an entry removed from the file leaves raw); returns the entries. The table is counted again afterwards."""
    table = sql.Identifier(SCHEMA, native_corrections.TABLE)
    cols = sql.SQL(", ").join(map(sql.Identifier, native_corrections.COLUMNS))
    with conn.cursor() as cur:
        cur.execute(sql.SQL("truncate {}").format(table))
        cur.executemany(sql.SQL("insert into {} ({}) values ({})").format(
            table, cols, sql.SQL(", ").join([sql.Placeholder()] * len(native_corrections.COLUMNS))),
            [c.row() for c in corrections])
        n = cur.execute(sql.SQL("select count(*) from {}").format(table)).fetchone()[0]  # type: ignore[index]
    if n != len(corrections):
        raise LoadError(f"row count mismatch for {SCHEMA}.{native_corrections.TABLE}: {path.name} has "
                        f"{len(corrections)} entries, table has {n}. Nothing was loaded.")
    return n


def _csv_rows(path: Path) -> list[dict[str, str]]:
    with path.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def _check_owner_verdicts(conn: psycopg.Connection, staging_dir: Path) -> None:
    """#334 [safety], in the load transaction before any write. Raises LoadError (nothing is written):
    - AC-11-68 Load: the staging holds an approval or verdict row and a review id the database expects
      (composition_draft.expected_review_ids) is not the review_id of a staged verdict row (e.g. a gate that ran
      from drafts.csv without the database, or a hand-written staging file);
    - AC-11-67 Block (3): a staged approval row has the (dish_id, draft_sha256) of a `wrong` row, loaded earlier or
      staged in this run; or (#390, AC-11-88 Block (3)) a blocking row of raw.composition_refused_wrongs.
    Every problem found is named in one message."""
    approvals = _csv_rows(staging_dir / OUT["composition_draft_approvals"])
    verdicts = _csv_rows(staging_dir / OUT["composition_owner_reviews"])
    if not approvals and not verdicts:
        return
    problems: list[str] = []
    staged_ids = {v["review_id"] for v in verdicts}
    missing = sorted(rid for rid in composition_draft.expected_review_ids(conn) if rid not in staged_ids)
    if missing:
        problems.append(f"{composition_draft.REFUSED}: the staging has no verdict rows of {len(missing)} review "
                        f"id(s) the database expects ({', '.join(missing)}): each file is missing from the draft "
                        "folder or present but refused by the gate (AC-11-68). Read the gate's lines in the run "
                        "report of `flavor-pipeline stage` (run with the database and every review file in the draft "
                        f"folder), {composition_draft.RESTORE_MSG} if it is missing, and fix a refused one (keep it "
                        "in the folder).")
    wrong = composition_draft.db_wrong_hashes(conn) | {
        (v["dish_id"], v["draft_sha256"]) for v in verdicts if v["verdict"] == "wrong"}
    # #390 (AC-11-88 Block (3)): a blocking refused `wrong` row, recorded earlier or staged in this run; an any-hash
    # row (unreleased, or staged now) blocks every hash of its dish. Checked even when a review id is missing, so
    # the message always names a blocked dish.
    refused_hashed, refused_any = composition_draft.db_refused_blocks(conn)
    for r in _csv_rows(staging_dir / OUT["composition_refused_wrongs"]):
        if (r.get("marked_sha256") or "").strip():
            refused_hashed.add((r["dish_id"], r["marked_sha256"].strip()))
        else:
            refused_any.add(r["dish_id"])
    wrong |= refused_hashed
    blocked = sorted({a["dish_id"] for a in approvals
                      if (a["dish_id"], a["draft_sha256"]) in wrong or a["dish_id"] in refused_any})
    if blocked:
        problems.append(f"a staged approval is on a draft the owner marked `wrong` (AC-11-67, AC-11-88): "
                        f"{', '.join(blocked)}.")
    if problems:
        raise LoadError(" ".join(problems) + " Nothing was loaded.")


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
        header = _header(p)
        if header != t.columns and (t.legacy_columns is None or header != t.legacy_columns):
            raise LoadError(f"{p.name}: header does not match {t.qualified}.\n  file:     {header}\n"
                            f"  expected: {list(t.columns)}")
        counts[t.qualified] = count_csv_rows(p)
    return counts


def load(url: str, staging_dir: Path, lexicon_path: Path = lx.LEXICON_PATH,
         expansion_rules_path: Path | None = None, relabel_corrections_path: Path | None = None,
         native_name_corrections_path: Path | None = None) -> dict[str, int]:
    """Replace the contents of every raw table with its staging CSV and raw.ingredient_lexicon with the lexicon file;
    upsert raw.draft_expansion_rules from the expansion rules file and raw.relabel_corrections from the corrections
    file; refill raw.native_name_corrections from the native-name corrections file (default: the committed
    data/seed/native_name_corrections.json). Returns rows per table. A refused relabel corrections file raises
    CorrectionsLoadError (a LoadError and a ValueError), a native-name corrections file that breaks the format
    (AC-11-63) a LoadError, both before anything is written."""
    expected = check_staging(staging_dir)
    try:
        lex_rows = lx.rows(lx.load_lexicon(lexicon_path))
    except lx.LexiconError as e:
        raise LoadError(str(e)) from e
    rules_path = expansion_rules_path or composition_draft.EXPANSION_RULES_PATH
    try:
        composition_draft.load_expansion_rules(rules_path)
    except ValueError as e:
        raise LoadError(str(e)) from e
    corrections_path = Path(relabel_corrections_path or relabel_corrections.CORRECTIONS_PATH)
    try:
        corrections = relabel_corrections.load_corrections(corrections_path)
    except relabel_corrections.CorrectionsError as e:
        raise CorrectionsLoadError(str(e)) from e
    native_path = Path(native_name_corrections_path or native_corrections.CORRECTIONS_PATH)
    try:
        native_rows = native_corrections.load_corrections(native_path)
    except native_corrections.NativeCorrectionsError as e:
        raise LoadError(str(e)) from e
    lex_table = f"{SCHEMA}.{LEXICON_TABLE}"
    loaded: dict[str, int] = {}
    with psycopg.connect(url) as conn:  # one transaction: commit on success, rollback on any error
        step = "owner verdict checks"
        try:
            _check_owner_verdicts(conn, staging_dir)
            step = "truncate raw tables"
            conn.execute(sql.SQL("truncate {}").format(
                sql.SQL(", ").join(sql.Identifier(SCHEMA, t.table) for t in TABLES if t.append_key is None)))
            for t in TABLES:
                step = f"{t.qualified} from {t.csv}"
                if t.append_key is not None:
                    loaded[t.qualified] = _append(conn, t, staging_dir, expected[t.qualified])
                    continue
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
            step = f"{SCHEMA}.{EXPANSION_TABLE} from {rules_path}"
            loaded[f"{SCHEMA}.{EXPANSION_TABLE}"] = _load_expansion_rules(conn, rules_path)
            step = f"{SCHEMA}.{CORRECTIONS_TABLE} from {corrections_path}"
            loaded[f"{SCHEMA}.{CORRECTIONS_TABLE}"] = _load_corrections(conn, corrections, corrections_path)
            step = f"{SCHEMA}.{native_corrections.TABLE} from {native_path}"
            loaded[f"{SCHEMA}.{native_corrections.TABLE}"] = _load_native_corrections(conn, native_rows, native_path)
        except psycopg.Error as e:
            raise LoadError(f"load failed and was rolled back ({step}): {e}") from e
    return loaded
