"""Claude dietary labels for the relabel-era dishes, behind two passes and a per-rule spot check (#431 [safety];
docs/features/11-data-model.md AC-11-107 to AC-11-111).

The labels are written by Claude in a Claude Code session on the owner's subscription. Nothing here calls a model
or any network service: this module writes the labeller's input file, checks and loads the delivery, writes the
owner's spot-check sheet, runs the per-rule gate and prints the report. Its files are external data (git-ignored),
in <external dir>/claude_dietary_labels/:

  inputs.json                       the labeller's input (AC-11-107 Inputs): a JSON array, one object per dish in
                                    scope, from the dbt model intermediate.int_dietary_label_inputs plus
                                    removed_by_rule; dish facts only, no user data
  labels.csv, manifest.json         the delivery (AC-11-108 Files), loaded by `flavor-pipeline load-claude-labels`
  spot_check_claude_labels.csv      the seeded sheet of `compatible` candidates (AC-11-110 Sheet)
  spot_check_claude_labels*.csv     review files the owner marked `ok` / `wrong`, read by the gate in
                                    `flavor-pipeline run` / `stage` (AC-11-110 Recording, Gate)

The rule definitions the labeller uses are RULE_DEFINITIONS in flavor_pipeline/label/dietary.py (13 rules). The
evidence-check word lists of AC-11-109 live once, in data/seed/dietary/claude_label_evidence.csv: this module reads
them (SUBJECT_WORDS, ABSENCE_WORDS, SOURCE_WORDS, DOUBT_WORDS) and dbt reads the same file as the seed
`claude_label_evidence` (intermediate.int_dietary_claude_labels, where the combined status is computed).

    uv run --project pipeline python -m flavor_pipeline.label claude-inputs     # needs DATABASE_URL, after dbt build
    uv run --project pipeline flavor-pipeline load-claude-labels --labels <csv> --manifest <json> --inputs <json>
    uv run --project pipeline python -m flavor_pipeline.label claude-sheet      # needs DATABASE_URL, after dbt build
    uv run --project pipeline python -m flavor_pipeline.label claude-status     # needs DATABASE_URL
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import math
import random
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from collections.abc import Iterable, Mapping, Sequence
from decimal import Decimal
from pathlib import Path
from typing import Any

from flavor_pipeline import composition_draft as cd
from flavor_pipeline.database import REPO_ROOT
from flavor_pipeline.io import utc_now
from flavor_pipeline.quality import Step

LABEL_DIR = "claude_dietary_labels"
SOURCE = "claude_label"
# AC-11-108 Files: the rule ids, in this order
RULES = ("vegetarian", "vegan", "halal", "pork_free", "dairy_free", "egg_free", "fish_free", "shellfish_free",
         "tree_nut_free", "peanut_free", "gluten_free", "soy_free", "sesame_free")
STATUSES = ("compatible", "not_compatible", "unknown")
# AC-11-110 (owner decision 2026-12-30, Open question 8): `compatible` rows checked per rule
K = 10
DEFAULT_SEED = 431
INPUTS_FILE = "inputs.json"
LABELS_FILE = "labels.csv"
MANIFEST_FILE = "manifest.json"
SHEET_FILE = "spot_check_claude_labels.csv"
REVIEW_GLOB = "spot_check_claude_labels*.csv"
REASON_MIN, REASON_MAX = 10, 240
VERDICTS = ("ok", "wrong")
SHOWN = ("compatible", "omit_on_request", "variant_only")  # statuses that show a dish to a user with that rule

# the model's columns (AC-11-107 Inputs: the model carries no grammar and no hash) and the keys of inputs.json
INPUT_COLUMNS = ("dish_id", "canonical_name", "variant_label", "version_note", "country_code", "region", "meal_role",
                 "hidden_ingredient_risks", "rules_to_label")
INPUT_FILE_KEYS = (*INPUT_COLUMNS[:7], "flavour_grammar", "hidden_ingredient_risks", "removed_by_rule",
                   "rules_to_label", "input_sha256")
CSV_COLUMNS = ("dish_id", "rule", "status_a", "reason_a", "status_b", "reason_b", "input_sha256", "label_version")
MANIFEST_KEYS = ("label_version", "labels_sha256", "row_count", "inputs_sha256", "pass_a", "pass_b")
SHEET_COLUMNS = ("label_version", "rule", "dish_id", "canonical_name", "variant_label", "country_code", "region",
                 "ingredients", "hidden_ingredient_risks", "reason_a", "reason_b", "label_sha256", "verdict", "note")
# the gate's staging files (run.OUT) -> raw.dietary_label_reviews, raw.dietary_label_batch_approvals (load.TABLES)
REVIEWS_FILE = "dietary_label_reviews.csv"
APPROVALS_FILE = "dietary_label_batch_approvals.csv"
REVIEW_COLUMNS = ("dish_id", "rule", "label_version", "label_sha256", "verdict", "review_id", "review_file",
                  "recorded_at", "source")
APPROVAL_COLUMNS = ("label_version", "rule", "review_id", "n_checked", "approved_at")
LABELS_TABLE = "raw.dietary_claude_labels"
REVIEWS_TABLE = "raw.dietary_label_reviews"
APPROVALS_TABLE = "raw.dietary_label_batch_approvals"
CLAUDE_MODEL = "intermediate.int_dietary_claude_labels"
INPUTS_MODEL = "intermediate.int_dietary_label_inputs"
HEX64 = re.compile(r"[0-9a-f]{64}")
# [safety] the label_sha256 recorded for a `wrong` whose label_sha256 cell is malformed (not 64 lowercase hex, blank):
# the file is refused (approves nothing) but the `wrong` is kept, so its batch stays blocked for good after the file
# is deleted (AC-11-110 Recording and Block; as composition keeps the `wrong` rows of refused files, AC-11-88). A
# block is per batch (label_version, rule) and never reads the hash, so this placeholder only fills the column.
MALFORMED_HASH = "0" * 64

# ---------------------------------------------------------------- the evidence-check word lists (AC-11-109)
EVIDENCE_SEED = REPO_ROOT / "data" / "seed" / "dietary" / "claude_label_evidence.csv"


def _word_lists(path: Path = EVIDENCE_SEED) -> tuple[dict[str, tuple[str, ...]], tuple[str, ...], tuple[str, ...],
                                                       tuple[str, ...]]:
    """(subject words per rule, absence words, source words, doubt words) from the seed file."""
    subject: dict[str, list[str]] = {rule: [] for rule in RULES}
    lists: dict[str, list[str]] = {"absence": [], "source": [], "doubt": []}
    with path.open(newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            word = (r.get("word") or "").strip()
            kind = (r.get("list") or "").strip()
            if not word:
                continue
            if kind == "subject":
                subject[(r.get("rule") or "").strip()].append(word)
            else:
                lists[kind].append(word)
    return ({rule: tuple(ws) for rule, ws in subject.items()}, tuple(lists["absence"]), tuple(lists["source"]),
            tuple(lists["doubt"]))


SUBJECT_WORDS, ABSENCE_WORDS, SOURCE_WORDS, DOUBT_WORDS = _word_lists()


class ClaudeLabelError(ValueError):
    """A refused delivery or command: nothing was written."""


# ---------------------------------------------------------------- statistics (AC-11-111)
Z95 = 1.959963984540054


def upper_bound_95(n: int) -> float:
    """One-sided 95 % upper bound on a rate when 0 events were seen in n trials: 1 - 0.05^(1/n)."""
    return 1 - 0.05 ** (1 / n)


def upper_bound_text(n: int) -> str:
    """"0 of n: below X %, not zero"; n = 0: no row checked, so no `compatible` label applies."""
    if n <= 0:
        return "no rows checked: no `compatible` label applied"
    return f"0 of {n}: below {100 * upper_bound_95(n):.1f} %, not zero"


def pooled_bound_text(ns: Iterable[int]) -> str:
    """The same bound on the summed n of the approved rules, marked as assuming one error rate shared by all rules."""
    ns = [n for n in ns if n > 0]
    if not ns:
        return "pooled: no approved rule, no rows checked: no `compatible` label applied"
    return (f"pooled over {len(ns)} approved rule(s): {upper_bound_text(sum(ns))} (assumes one error rate shared by "
            "all rules)")


def wilson_interval(k: int, n: int) -> tuple[float, float]:
    """95 % Wilson score interval of the rate k / n, as fractions."""
    if n <= 0:
        return 0.0, 1.0
    p = k / n
    denom = 1 + Z95 * Z95 / n
    centre = (p + Z95 * Z95 / (2 * n)) / denom
    half = Z95 * math.sqrt(p * (1 - p) / n + Z95 * Z95 / (4 * n * n)) / denom
    return max(0.0, centre - half), min(1.0, centre + half)


# ---------------------------------------------------------------- hashes
def label_sha256(r: dict[str, Any]) -> str:
    """AC-11-108 Table: sha256 of the UTF-8 JSON array of the eight fields, no spaces, no ASCII escaping."""
    arr = [r["dish_id"], r["rule"], r["status_a"], r["reason_a"], r["status_b"], r["reason_b"], r["input_sha256"],
           r["label_version"]]
    return hashlib.sha256(json.dumps(arr, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()


_JSON_ESCAPES = {'"': '\\"', "\\": "\\\\", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t"}


def _pg_number(v: int | float | Decimal) -> str:
    """A JSON number as Postgres prints a jsonb numeric: plain digits, no exponent, the scale kept as written."""
    if isinstance(v, int):
        return str(v)
    d = v if isinstance(v, Decimal) else Decimal(repr(v))
    if not d.is_finite():
        raise ClaudeLabelError(f"the grammar holds a number JSON cannot carry: {v!r}")
    if d.is_zero():
        d = abs(d)
    return f"{d:f}"


def _pg_string(text: str) -> str:
    out = []
    for ch in text:
        if ch in _JSON_ESCAPES:
            out.append(_JSON_ESCAPES[ch])
        elif ord(ch) < 0x20:
            out.append(f"\\u{ord(ch):04x}")
        else:
            out.append(ch)
    return '"' + "".join(out) + '"'


def pg_jsonb_text(value: Any) -> str:
    """The text Postgres prints for `value` as jsonb (`::text`): object keys ordered by byte length, then bytes (a
    later duplicate key wins), `", "` between members and elements, `": "` after a key, strings escaped as
    escape_json does (only `"`, `\\` and control characters), numbers as numerics (see _pg_number)."""
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, (int, float, Decimal)):
        return _pg_number(value)
    if isinstance(value, str):
        return _pg_string(value)
    if isinstance(value, Mapping):
        keys = sorted(value, key=lambda k: (len(str(k).encode("utf-8")), str(k).encode("utf-8")))
        return "{" + ", ".join(f"{_pg_string(str(k))}: {pg_jsonb_text(value[k])}" for k in keys) + "}"
    if isinstance(value, (list, tuple)):
        return "[" + ", ".join(pg_jsonb_text(x) for x in value) + "]"
    raise ClaudeLabelError(f"the grammar holds a value JSON cannot carry: {type(value).__name__}")


def load_grammar(text: str) -> Any:
    """A jsonb text as Python, numbers kept exactly (Decimal), so pg_jsonb_text gives the database's text back."""
    return json.loads(text, parse_float=Decimal)


def input_sha256(grammar: Any, note: str | None) -> str:
    """AC-11-107 Input hash, the one Python function: sha256 of the UTF-8 text of
    `jsonb_build_object('flavour_grammar', <grammar>, 'hidden_ingredient_risks', coalesce(<note>, ''))::text`, from
    exactly the grammar and note written to inputs.json (a note of None counts as ''). The build-time Application
    step computes the same formula in SQL (macro claude_input_sha256). A grammar given as text is parsed first."""
    if isinstance(grammar, str):
        grammar = load_grammar(grammar)
    text = pg_jsonb_text({"flavour_grammar": grammar, "hidden_ingredient_risks": note or ""})
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _sha256_file(path: Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


# ---------------------------------------------------------------- database helpers
def _connect(url: str):
    import psycopg

    return psycopg.connect(url, connect_timeout=cd.CONNECT_TIMEOUT)


def _has(conn, relation: str) -> bool:
    return conn.execute("select to_regclass(%s)", (relation,)).fetchone()[0] is not None


def _require(conn, *relations: str) -> None:
    missing = [r for r in relations if not _has(conn, r)]
    if missing:
        raise ClaudeLabelError(f"{', '.join(missing)} not found: apply the migrations and run `dbt build` first")


# ---------------------------------------------------------------- inputs (AC-11-107 Inputs)
COMPOSITION_MODELS = ("intermediate.int_composition_draft", "intermediate.int_composition_draft_delivered")


def _switched_removed(conn, dish_ids: Sequence[str]) -> dict[str, str]:
    """removed_by_rule (AC-11-76) of switched relabel-era dishes: the exception and `retired_adds` entries of the
    loaded expansion rules on the dish's catalog grammar (its approved draft, which keeps every delivered item) and
    its description texts. Never reads the relabel grammar (AC-11-43). Only non-blank texts."""
    if not dish_ids:
        return {}
    rules = cd._db_rules(conn)
    file_rules = cd.load_expansion_rules()
    out: dict[str, str] = {}
    for dish_id, name, label, note, grammar in conn.execute(
            """select dish_id, canonical_name, variant_label, version_note, flavour_grammar
                 from marts.dim_dish
                where source = 'catalog' and dish_id = any(%s)""",
            (list(dish_ids),)):
        descriptions = (name, label, dish_id.split("/", 1)[1] if "/" in dish_id else "", note)
        items = cd._grammar_items(grammar)
        text = cd.removed_by_rule(items, descriptions, items, rules, file_rules)
        if text:
            out[dish_id] = text
    return out


def current_grammars(conn, switched: Sequence[str], pending: Sequence[str]) -> dict[str, Any]:
    """AC-11-107 Inputs: the grammar the dietary derivation reads, as written to inputs.json, numbers kept exactly:
    marts.dim_dish.flavour_grammar for a switched dish, intermediate.int_composition_draft.flavour_grammar_draft for
    a pending dish. Never the relabel grammar. A dish without one is missing from the result."""
    out: dict[str, Any] = {}
    if switched:
        for dish_id, text in conn.execute(
                "select dish_id, flavour_grammar::text from marts.dim_dish "
                "where source = 'catalog' and dish_id = any(%s) and flavour_grammar is not null",
                (list(switched),)):
            out[dish_id] = load_grammar(text)
    if pending:
        for dish_id, text in conn.execute(
                "select dish_id, flavour_grammar_draft::text from intermediate.int_composition_draft "
                "where dish_id = any(%s) and flavour_grammar_draft is not null", (list(pending),)):
            out[dish_id] = load_grammar(text)
    return out


def input_rows(conn) -> list[dict[str, Any]]:
    """The objects of inputs.json: the rows of int_dietary_label_inputs (sorted by dish_id), the grammar read here
    (current_grammars), input_sha256 (input_sha256 on that grammar and the note) and removed_by_rule (AC-11-76; null
    when nothing was removed): for a pending dish the composition sheet's text (AC-11-56), for a switched dish the
    same rules on its catalog grammar. Fails closed (nothing written) when a composition model is missing or a dish
    in scope has no grammar (spec rule 4)."""
    _require(conn, INPUTS_MODEL, "marts.dim_dish")
    missing = [m for m in COMPOSITION_MODELS if not _has(conn, m)]
    if missing:
        raise ClaudeLabelError(f"{', '.join(missing)} not found, so removed_by_rule is unknown: run `dbt build` "
                               "first; no inputs.json was written")
    cur = conn.execute(f"select {', '.join(INPUT_COLUMNS)}, is_switched "  # noqa: S608  fixed column list
                       "from intermediate.int_dietary_label_inputs order by dish_id")
    cols = [c.name for c in cur.description]
    rows = [dict(zip(cols, r, strict=True)) for r in cur.fetchall()]
    switched = [r["dish_id"] for r in rows if r["is_switched"]]
    grammars = current_grammars(conn, switched, [r["dish_id"] for r in rows if not r["is_switched"]])
    no_grammar = [r["dish_id"] for r in rows if r["dish_id"] not in grammars]
    if no_grammar:
        raise ClaudeLabelError(f"no flavour_grammar for {len(no_grammar)} dish(es) in scope ({', '.join(no_grammar)}): "
                               "run `dbt build` first; no inputs.json was written")
    state = cd.state_from_connection(conn)
    if state.removed_unknown:
        raise ClaudeLabelError("removed_by_rule of the pending dishes is unknown (the composition models are "
                               "incomplete): run `dbt build` first; no inputs.json was written")
    removed = {**_switched_removed(conn, switched), **state.removed}
    out = []
    for r in rows:
        r["rules_to_label"] = list(r["rules_to_label"])
        r["flavour_grammar"] = grammars[r["dish_id"]]
        r["input_sha256"] = input_sha256(r["flavour_grammar"], r["hidden_ingredient_risks"])
        r["removed_by_rule"] = removed.get(r["dish_id"]) or None
        out.append({k: r[k] for k in INPUT_FILE_KEYS})
    return out


def inputs_text(rows: Sequence[dict[str, Any]]) -> str:
    """inputs.json: a JSON array, one object per line; the grammar written as the database prints it (numbers kept
    exactly, so input_sha256 recomputed from the file equals the database's)."""
    def entry(r: dict[str, Any]) -> str:
        return "{" + ", ".join(
            f"{json.dumps(k)}: {pg_jsonb_text(v) if k == 'flavour_grammar' else json.dumps(v, ensure_ascii=False)}"
            for k, v in r.items()) + "}"
    return "[\n" + ",\n".join(entry(r) for r in rows) + "\n]\n"


def write_inputs(url: str, label_dir: Path) -> tuple[Path, int, int]:
    """Write inputs.json; returns (path, dishes, pairs). Nothing is written when input_rows fails."""
    with _connect(url) as conn:
        rows = input_rows(conn)
    label_dir.mkdir(parents=True, exist_ok=True)
    path = label_dir / INPUTS_FILE
    path.write_text(inputs_text(rows), encoding="utf-8")
    return path, len(rows), sum(len(r["rules_to_label"]) for r in rows)


# ---------------------------------------------------------------- the loader (AC-11-108)
def _git_would_commit(path: Path) -> bool:
    return cd._git_would_track(Path(path).resolve())


def _read_labels_csv(path: Path) -> tuple[list[str], list[dict[str, str]]]:
    with Path(path).open(newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        rows = list(reader)
        return list(reader.fieldnames or []), rows


def check_delivery(labels: Path, manifest: Path, inputs: Path) -> tuple[dict[str, Any], list[dict[str, str]],
                                                                         dict[str, dict[str, Any]]]:
    """The file checks of AC-11-108 Loader (everything but the database scope). Raises ClaudeLabelError naming the
    first problem. Returns (manifest, rows with label_sha256, inputs by dish_id)."""
    labels, manifest, inputs = Path(labels), Path(manifest), Path(inputs)
    for p in (labels, manifest, inputs):
        if not p.is_file():
            raise ClaudeLabelError(f"{p} not found")
        if _git_would_commit(p):
            raise ClaudeLabelError(f"{p} is a path git would commit: keep the delivery in the git-ignored "
                                   f"data/external/{LABEL_DIR}/ or outside the repo")
    try:
        m = json.loads(manifest.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        raise ClaudeLabelError(f"{manifest.name} is not JSON: {e}") from e
    if not isinstance(m, dict) or any(k not in m for k in MANIFEST_KEYS):
        raise ClaudeLabelError(f"{manifest.name} must hold {', '.join(MANIFEST_KEYS)}")
    pass_a, pass_b = (str(m.get("pass_a") or "").strip(), str(m.get("pass_b") or "").strip())
    if not pass_a or not pass_b:
        raise ClaudeLabelError(f"{manifest.name}: pass_a and pass_b must both name a labelling session (AC-11-109)")
    if pass_a == pass_b:
        raise ClaudeLabelError(f"{manifest.name}: pass_a and pass_b name the same session {pass_a!r}: the two passes "
                               "must be two separate sessions (AC-11-109)")
    version = str(m.get("label_version") or "").strip()
    if not version:
        raise ClaudeLabelError(f"{manifest.name}: label_version is blank")
    if _sha256_file(labels) != str(m["labels_sha256"]).strip().lower():
        raise ClaudeLabelError(f"the sha256 of {labels.name} differs from the manifest's labels_sha256")
    if _sha256_file(inputs) != str(m["inputs_sha256"]).strip().lower():
        raise ClaudeLabelError(f"the sha256 of {inputs.name} differs from the manifest's inputs_sha256")
    header, rows = _read_labels_csv(labels)
    if tuple(header) != CSV_COLUMNS:
        raise ClaudeLabelError(f"{labels.name} columns {header} are not exactly {list(CSV_COLUMNS)} (header)")
    if not isinstance(m["row_count"], int) or isinstance(m["row_count"], bool) or len(rows) != m["row_count"]:
        raise ClaudeLabelError(f"{labels.name} has {len(rows)} rows, the manifest's row_count is {m['row_count']!r}")
    seen: set[tuple[str, str]] = set()
    for i, r in enumerate(rows, start=2):
        for c in CSV_COLUMNS:
            if r.get(c) is None or not r[c].strip():
                raise ClaudeLabelError(f"{labels.name} line {i}: column {c} is blank")
        if r["label_version"] != version:
            raise ClaudeLabelError(f"{labels.name} line {i}: label_version {r['label_version']!r} differs from the "
                                   f"manifest's {version!r}")
        if r["rule"] not in RULES:
            raise ClaudeLabelError(f"{labels.name} line {i}: rule {r['rule']!r} is not one of {', '.join(RULES)}")
        for c in ("status_a", "status_b"):
            if r[c] not in STATUSES:
                raise ClaudeLabelError(f"{labels.name} line {i}: {c} {r[c]!r} is not one of {', '.join(STATUSES)}")
        for c in ("reason_a", "reason_b"):
            text = r[c]
            if "\n" in text or "\r" in text:
                raise ClaudeLabelError(f"{labels.name} line {i}: {c} has a line break (one line of plain English)")
            if not REASON_MIN <= len(text) <= REASON_MAX:
                raise ClaudeLabelError(f"{labels.name} line {i}: {c} has {len(text)} characters, allowed "
                                       f"{REASON_MIN} to {REASON_MAX}")
        if not HEX64.fullmatch(r["input_sha256"]):
            raise ClaudeLabelError(f"{labels.name} line {i}: input_sha256 is not 64 lowercase hex")
        key = (r["dish_id"], r["rule"])
        if key in seen:
            raise ClaudeLabelError(f"{labels.name} line {i}: the pair {key} repeats")
        seen.add(key)
    try:
        doc = json.loads(inputs.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        raise ClaudeLabelError(f"{inputs.name} is not JSON: {e}") from e
    if not isinstance(doc, list) or not all(isinstance(x, dict) and isinstance(x.get("dish_id"), str)
                                            and isinstance(x.get("rules_to_label"), list)
                                            and isinstance(x.get("input_sha256"), str) for x in doc):
        raise ClaudeLabelError(f"{inputs.name} must be a JSON array of dish objects (dish_id, rules_to_label, "
                               "input_sha256), as `claude-inputs` writes it")
    by_id = {x["dish_id"]: x for x in doc}
    for i, r in enumerate(rows, start=2):
        x = by_id.get(r["dish_id"])
        if x is None:
            raise ClaudeLabelError(f"{labels.name} line {i}: dish {r['dish_id']!r} is not in {inputs.name} "
                                   "(rules_to_label)")
        if r["rule"] not in x["rules_to_label"]:
            raise ClaudeLabelError(f"{labels.name} line {i}: the pair ({r['dish_id']}, {r['rule']}) is not in that "
                                   f"dish's rules_to_label in {inputs.name}")
        if r["input_sha256"] != x["input_sha256"]:
            raise ClaudeLabelError(f"{labels.name} line {i}: input_sha256 differs from dish {r['dish_id']!r} in "
                                   f"{inputs.name}")
    for x in doc:
        for rule in x["rules_to_label"]:
            if (x["dish_id"], rule) not in seen:
                raise ClaudeLabelError(f"the pair ({x['dish_id']}, {rule}) of rules_to_label in {inputs.name} has "
                                       f"no row in {labels.name} (missing)")
    out = []
    for r in rows:
        row = {c: r[c] for c in CSV_COLUMNS}
        row["label_sha256"] = label_sha256(row)
        out.append(row)
    return m, out, by_id


def load_claude_labels(url: str, labels: Path, manifest: Path, inputs: Path) -> dict[str, int]:
    """AC-11-108 Loader and Table: check the delivery, then upsert its rows into raw.dietary_claude_labels in one
    transaction (an unchanged row is left as it is, so loading the same files twice changes nothing). Raises
    ClaudeLabelError (nothing written) on the first problem. Returns counts: rows, written, unchanged,
    no_longer_unknown (pairs loaded whose status is no longer `unknown` in the database: the derivation ignores
    them, AC-11-107 (c))."""
    _, rows, _ = check_delivery(labels, manifest, inputs)
    with _connect(url) as conn:
        # [safety] #436 (AC-11-108 Loader): the review and approval tables are needed for the retired-version check
        _require(conn, LABELS_TABLE, INPUTS_MODEL, REVIEWS_TABLE, APPROVALS_TABLE)
        model = {d: (set(r), sw, note) for d, r, sw, note in conn.execute(
            "select dish_id, rules_to_label, is_switched, hidden_ingredient_risks "
            "from intermediate.int_dietary_label_inputs")}
        scope = {d: m[0] for d, m in model.items()}
        for r in rows:
            if r["dish_id"] not in scope:
                raise ClaudeLabelError(f"dish {r['dish_id']!r} is not in scope in the database now (AC-11-107 Scope: "
                                       "a relabel-era dish with a pair still unknown); nothing was loaded")
        # [safety] AC-11-107 Input hash: recompute input_sha256 with the one function from the grammar and note the
        # derivation reads now; a row whose hash differs (the draft or note changed after inputs.json was written)
        # is void, and the delivery is refused
        dishes = sorted({r["dish_id"] for r in rows})
        grammars = current_grammars(conn, [d for d in dishes if model[d][1]], [d for d in dishes if not model[d][1]])
        current = {d: input_sha256(grammars[d], model[d][2]) for d in dishes if d in grammars}
        void = sorted({r["dish_id"] for r in rows if current.get(r["dish_id"]) != r["input_sha256"]})
        if void:
            raise ClaudeLabelError(f"input_sha256 differs from the current grammar and note of {len(void)} dish(es) "
                                   f"({', '.join(void)}): their labels are void (the draft or note changed after "
                                   "inputs.json was written); write inputs.json again and deliver new labels under a "
                                   "new label_version; nothing was loaded")
        # [safety] a batch approval covers the rows of its label_version as they were checked: a delivery under a
        # label_version that already has stored rows must repeat them byte for byte (no changed row, no new pair);
        # a fixed batch needs a new label_version and a new sheet (AC-11-108 Table, AC-11-110 Gate and Block)
        version = rows[0]["label_version"] if rows else None
        same_version = {(d, r): h for d, r, h in conn.execute(
            "select dish_id, rule, label_sha256 from raw.dietary_claude_labels where label_version = %s",
            (version,))}
        if same_version:
            for r in rows:
                key = (r["dish_id"], r["rule"])
                if key not in same_version:
                    raise ClaudeLabelError(
                        f"label_version {version!r} already has stored rows and the pair {key} is not one of them: "
                        "a new or changed delivery needs a new label_version (AC-11-108, AC-11-110); nothing was "
                        "loaded")
                if same_version[key] != r["label_sha256"]:
                    raise ClaudeLabelError(
                        f"label_version {version!r} already has stored rows and the row {key} differs from the "
                        "stored one: a changed row needs a new label_version (AC-11-108, AC-11-110); nothing was "
                        "loaded")
        elif version is not None and conn.execute(
                f"select exists (select 1 from {REVIEWS_TABLE} where label_version = %s) "  # noqa: S608  constants
                f"or exists (select 1 from {APPROVALS_TABLE} where label_version = %s)",
                (version, version)).fetchone()[0]:
            # [safety] #436 (AC-11-108 Loader, coordinator default 2026-12-31: stricter only): a label_version with
            # review or approval rows but no stored row is retired (its rows were replaced under a newer version, or
            # a review file named it); delivering under it again could revive an old approval or meet an old `wrong`
            raise ClaudeLabelError(
                f"label_version {version!r} has review or approval rows but no stored label rows: a retired "
                "label_version cannot be used again; deliver under a new label_version; nothing was loaded")
        no_longer =sum(1 for r in rows if r["rule"] not in scope[r["dish_id"]])
        cols = ", ".join((*CSV_COLUMNS, "label_sha256", "source"))
        updates = ", ".join(f"{c} = excluded.{c}" for c in (*CSV_COLUMNS[2:], "label_sha256", "source"))
        changed = " or ".join(f"t.{c} is distinct from excluded.{c}" for c in (*CSV_COLUMNS[2:], "label_sha256",
                                                                                "source"))
        written = 0
        with conn.cursor() as cur:
            for r in rows:
                values = ", ".join(["%s"] * (len(CSV_COLUMNS) + 2))
                cur.execute(
                    f"insert into {LABELS_TABLE} as t ({cols}) values ({values}) "  # noqa: S608  fixed column lists
                    f"on conflict (dish_id, rule) do update set {updates}, _loaded_at = now() where {changed}",
                    (*(r[c] for c in CSV_COLUMNS), r["label_sha256"], SOURCE))
                written += cur.rowcount
    return {"rows": len(rows), "written": written, "unchanged": len(rows) - written, "no_longer_unknown": no_longer}


# ---------------------------------------------------------------- candidates and the sheet (AC-11-110)
CANDIDATES_SQL = """
select c.label_version, c.rule, c.dish_id, c.label_sha256, c.reason_a, c.reason_b,
       i.canonical_name, i.variant_label, i.country_code, i.region,
       case when i.is_switched then d.flavour_grammar else x.flavour_grammar_draft end as flavour_grammar,
       i.hidden_ingredient_risks, coalesce(d.pop_global, 0)::float8 as pop_global
  from intermediate.int_dietary_claude_labels c
  join intermediate.int_dietary_label_inputs i on i.dish_id = c.dish_id
  left join marts.dim_dish d on d.dish_id = c.dish_id
  left join intermediate.int_composition_draft x on x.dish_id = c.dish_id
 where c.combined_status = 'compatible'
   and c.rule = any(i.rules_to_label)
   and c.is_input_current
   and not (c.rule = any(i.lexicon_hit_rules))
 order by c.label_version, c.rule, c.dish_id
"""


def candidates(conn) -> list[dict[str, Any]]:
    """AC-11-110 Candidates: stored rows whose combined status is `compatible`, whose pair is in scope, whose
    input_sha256 is current and whose dish's grammar and note have no lexicon hit for the rule (last dbt build)."""
    _require(conn, CLAUDE_MODEL, INPUTS_MODEL, "intermediate.int_composition_draft", "marts.dim_dish")
    cur = conn.execute(CANDIDATES_SQL)
    cols = [c.name for c in cur.description]
    return [dict(zip(cols, r, strict=True)) for r in cur.fetchall()]


def _country(c: dict[str, Any]) -> str:
    return (c.get("country_code") or "").strip().upper()


def sample_candidates(pool: Sequence[dict[str, Any]], n: int, seed: int, preferred: set[str]) -> list[dict[str, Any]]:
    """A seeded sample of n candidate rows of one rule, weighted as AC-11-56 Sheet 1 and AC-11-77: ceil(0.6 n) rows
    from ASIAN_REGIONS when there are enough, at least half of them from China; up to floor(n / 5) famous US, French
    or Italian dishes (country_code) with the highest pop_global; the rest from China and non-Asian dishes, then the
    other Asian ones, a famous dish only when nothing else is left. In every group the dishes already picked for
    another rule (`preferred`) come first, so the owner reads few dishes. n or fewer candidates: all of them."""
    pool = sorted(pool, key=lambda c: c["dish_id"])
    if len(pool) <= n:
        return pool
    rng = random.Random(seed)  # noqa: S311  a reproducible sample, not a secret

    def ordered(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        rng.shuffle(items)
        return sorted(items, key=lambda c: c["dish_id"] not in preferred)  # stable: preferred first

    famous = sorted((c for c in pool if _country(c) in cd.FAMOUS_COUNTRIES),
                    key=lambda c: (c["dish_id"] not in preferred, -float(c.get("pop_global") or 0), c["dish_id"]))
    famous_ids = {c["dish_id"] for c in famous}
    china = ordered([c for c in pool if c["region"] == cd.CHINA and c["dish_id"] not in famous_ids])
    other_asian = ordered([c for c in pool if c["region"] in cd.ASIAN_REGIONS and c["region"] != cd.CHINA
                           and c["dish_id"] not in famous_ids])
    target = min(n, math.ceil(cd.ASIAN_SHARE * n))
    n_china = min(len(china), (target + 1) // 2)
    n_other = min(len(other_asian), target - n_china)
    n_china = min(len(china), target - n_other)
    picked = china[:n_china] + other_asian[:n_other]
    picked += famous[:min(n // 5, n - len(picked))]
    taken = {c["dish_id"] for c in picked}
    other_ids = {c["dish_id"] for c in other_asian}
    rest = ordered([c for c in pool if c["dish_id"] not in taken and c["dish_id"] not in famous_ids
                    and c["dish_id"] not in other_ids])
    rest_asian = [c for c in other_asian if c["dish_id"] not in taken]
    rest_famous = [c for c in famous if c["dish_id"] not in taken]
    picked += (rest + rest_asian + rest_famous)[:n - len(picked)]
    return picked


def _ingredients_text(grammar: Any) -> str:
    """The grammar's items as `tier: ingredient (optional)`, joined by `; `, in tier order base, body, accent."""
    if isinstance(grammar, str):
        try:
            grammar = json.loads(grammar)
        except json.JSONDecodeError:
            return ""
    if not isinstance(grammar, dict):
        return ""
    order = {"base": 0, "body": 1, "accent": 2}
    parts = []
    for tier in sorted(grammar, key=lambda t: (order.get(t, 3), t)):
        items = grammar[tier]
        for item in items if isinstance(items, list) else []:
            name = item.get("ingredient") if isinstance(item, dict) else None
            if isinstance(name, str) and name.strip():
                parts.append(f"{tier}: {name.strip()}" + (" (optional)" if item.get("optional") is True else ""))
    return "; ".join(parts)


def sheet_rows(cands: Sequence[dict[str, Any]], seed: int = DEFAULT_SEED, k: int = K) -> list[dict[str, Any]]:
    """Per label_version and rule, min(k, candidates) rows (sample_candidates), the dishes already picked for another
    rule preferred; rows grouped by dish (sorted by dish_id, then rule order, then label_version)."""
    groups: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for c in cands:
        groups[(c["label_version"], c["rule"])].append(c)
    picked_dishes: set[str] = set()
    chosen: list[dict[str, Any]] = []
    for i, (version, rule) in enumerate(sorted(groups, key=lambda g: (g[0], RULES.index(g[1])))):
        rows = sample_candidates(groups[(version, rule)], k, seed * 1000 + i, picked_dishes)
        picked_dishes |= {c["dish_id"] for c in rows}
        chosen += rows
    chosen.sort(key=lambda c: (c["dish_id"], RULES.index(c["rule"]), c["label_version"]))
    out = []
    for c in chosen:
        out.append({"label_version": c["label_version"], "rule": c["rule"], "dish_id": c["dish_id"],
                    "canonical_name": c["canonical_name"] or "", "variant_label": c["variant_label"] or "",
                    "country_code": c["country_code"] or "", "region": c["region"] or "",
                    "ingredients": _ingredients_text(c["flavour_grammar"]),
                    "hidden_ingredient_risks": c["hidden_ingredient_risks"] or "", "reason_a": c["reason_a"],
                    "reason_b": c["reason_b"], "label_sha256": c["label_sha256"], "verdict": "", "note": ""})
    return out


def sheet_text(rows: Sequence[dict[str, Any]], cands: Sequence[dict[str, Any]], k: int = K) -> str:
    """The sheet: `#` lines (what `ok` and `wrong` mean, counts only), then the CSV header and rows."""
    per_rule = Counter(r["rule"] for r in rows)
    per_cand = Counter(c["rule"] for c in cands)
    pre = [
        f"# Claude dietary label spot check (#431, AC-11-110): up to K = {k} `compatible` rows per rule and "
        "label_version, grouped by dish.",
        "# Mark every row's verdict lowercase `ok` or `wrong` (note is optional) and save the file in this folder as "
        "spot_check_claude_labels_reviewed_<date>.csv; a batch is approved only when every row of the file is marked.",
        "# wrong: the dish as commonly made contains an ingredient of that rule (a term or a hidden form), or either "
        "reason (reason_a, reason_b) states something false about the dish.",
        "# ok: the dish as commonly made contains no ingredient of that rule and both reasons are true.",
        "# One `wrong` blocks that rule's batch for good; other rules are not affected.",
        "# rows (candidates) per rule: " + ", ".join(f"{rule} {per_rule.get(rule, 0)} ({per_cand.get(rule, 0)})"
                                                     for rule in RULES),
        f"# dishes on this sheet: {len({r['dish_id'] for r in rows})}",
    ]
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=list(SHEET_COLUMNS), lineterminator="\n")
    w.writeheader()
    w.writerows(rows)
    return "\n".join(pre) + "\n" + buf.getvalue()


def write_sheet(url: str, label_dir: Path, seed: int = DEFAULT_SEED) -> tuple[Path, int, int]:
    """Write spot_check_claude_labels.csv; returns (path, rows, dishes)."""
    with _connect(url) as conn:
        cands = candidates(conn)
    rows = sheet_rows(cands, seed)
    label_dir.mkdir(parents=True, exist_ok=True)
    path = label_dir / SHEET_FILE
    path.write_text(sheet_text(rows, cands), encoding="utf-8")
    return path, len(rows), len({r["dish_id"] for r in rows})


# ---------------------------------------------------------------- the gate (AC-11-110 Recording, Gate, Block)
# [safety] #436 (AC-11-110 Unrecordable `wrong`): a `wrong` the gate cannot store stops the run and approves nothing
UNRECORDABLE = "unrecordable_wrongs"
UNRECORDABLE_REASONS = {
    "u1": "a `wrong` with a blank dish_id cannot be recorded",
    "u2": "a `wrong` with a blank label_version cannot be recorded",
    "u3": "a `wrong` whose rule is not one of the rule ids cannot be recorded",
    "u4": "a `wrong` in a refused file cannot be recorded",
    "u5": "a second `wrong` for the same dish_id and rule under another label_version cannot be recorded (one row "
          "per dish_id and rule per file)",
    "u6": "the file is not valid UTF-8 text, so its `wrong` rows cannot be read: it counts as one unrecordable row",
    "u7": "a cell reads `wrong` but the row is not recorded as a `wrong` (a stray cell, a shifted or repeated column, "
          "or a file refused for its header)",
}
REVIEW_KEY_COLUMNS = ("label_version", "rule", "dish_id", "label_sha256", "verdict")


def _trimmable(ch: str) -> bool:
    return ch.isspace() or unicodedata.category(ch) in ("Zs", "Cf")


def normalise_cell(value: str | None) -> str:
    """AC-11-110 (round 2): a review cell trimmed of whitespace and of Zs / Cf characters (U+200B, U+FEFF, ...) at
    both ends, then lowercased; used for the `verdict` read and the (u7) scan."""
    s = value or ""
    start, end = 0, len(s)
    while start < end and _trimmable(s[start]):
        start += 1
    while end > start and _trimmable(s[end - 1]):
        end -= 1
    return s[start:end].lower()


class ReviewFile:
    """One review file. `rows`: its rows (empty for a refused file), verdict normalised (normalise_cell), every
    other cell stripped, each with `_line` (the row's first line as an editor shows it: `#` lines and the header
    counted). `unrecordable`: the `wrong` rows the gate cannot store (AC-11-110 Unrecordable `wrong`, (u1) to (u7)),
    as {file, line, case[, reason]}."""

    def __init__(self, path: Path):
        self.path = Path(path)
        data = self.path.read_bytes()
        self.review_id = hashlib.sha256(data).hexdigest()
        self.refused: str | None = None
        self.rows: list[dict[str, str]] = []
        self.unrecordable: list[dict[str, Any]] = []
        git = _git_would_commit(self.path)
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            self.refused = "a path git would commit" if git else "not UTF-8 text"
            self._unrecordable(None, "u6")
            return
        lines = text.splitlines(keepends=True)
        i = 0
        while i < len(lines) and lines[i].startswith("#"):
            i += 1
        # every record with its first line as an editor shows it; csv.reader yields [] for a blank line, so a record
        # starts on the line after the previous record ended
        reader = csv.reader(io.StringIO("".join(lines[i:])))
        records: list[tuple[int, list[str]]] = []
        try:
            end = 0
            for cells in reader:
                records.append((i + end + 1, cells))
                end = reader.line_num
        except csv.Error as e:  # [safety] a file the gate cannot parse may hide a `wrong`: one unrecordable row
            self.refused = f"not readable as CSV ({e})"
            self._unrecordable(None, "u6", f"the file cannot be parsed as CSV ({e}), so its `wrong` rows cannot be "
                                           "read: it counts as one unrecordable row")
            return
        # the header is the first record after the `#` lines, as written (a blank line there is an empty header);
        # header variants (`Verdict`, `, ` separators) are never accepted, so such a file never approves
        header = records[0][1] if records else []
        if records:  # (u7) also the record read as the header: a deleted header line makes a `wrong` row the header
            self._scan_u7(records[0][0], header)
        rows = []  # (row, its raw cells) as csv.DictReader reads them: blank records skipped, a repeated column
        for line, cells in records[1:]:  # keeps its last cell, cells past the header width dropped from the row
            if not cells:
                continue
            r = {k: v.strip() for k, v in zip(header, cells, strict=False)}
            r.update({k: "" for k in header if k not in r})
            r["_line"] = line
            if "verdict" in r:
                r["verdict"] = normalise_cell(r["verdict"])
            rows.append((r, cells))
        missing = [c for c in REVIEW_KEY_COLUMNS if c not in header]
        if git:
            self.refused = "a path git would commit"
        elif missing:
            self.refused = f"missing columns {missing}"
        if self.refused:
            for r, cells in rows:
                if r.get("verdict") == "wrong":  # (u4) every `wrong` of a refused file
                    self._unrecordable(r["_line"], "u4")
                else:
                    self._scan_u7(r["_line"], cells)
            return
        self.rows = [r for r, _ in rows]
        recorded: dict[tuple[str, str], str] = {}  # (dish_id, rule) -> label_version of the `wrong` marked() keeps
        for r, cells in rows:
            if r["verdict"] != "wrong":
                self._scan_u7(r["_line"], cells)
            elif not r["dish_id"]:
                self._unrecordable(r["_line"], "u1")
            elif not r["label_version"]:
                self._unrecordable(r["_line"], "u2")
            elif r["rule"] not in RULES:
                self._unrecordable(r["_line"], "u3")
            elif recorded.setdefault((r["dish_id"], r["rule"]), r["label_version"]) != r["label_version"]:
                self._unrecordable(r["_line"], "u5")

    def _scan_u7(self, line: int, cells: Sequence[str]) -> None:
        """(u7) a record not recorded as a `wrong` with any cell (any column, a cell past the header width, a
        repeated column) that normalises to exactly `wrong`."""
        if any(normalise_cell(c) == "wrong" for c in cells):
            self._unrecordable(line, "u7")

    def _unrecordable(self, line: int | None, case: str, reason: str | None = None) -> None:
        self.unrecordable.append({"file": self.path.name, "line": line, "case": case,
                                  **({"reason": reason} if reason else {})})

    @staticmethod
    def valid(r: dict[str, str]) -> bool:
        return bool(r["dish_id"] and r["label_version"] and r["rule"] in RULES and HEX64.fullmatch(r["label_sha256"]))

    @property
    def complete(self) -> bool:
        """Every row marked, every row well formed, one row per (dish_id, rule)."""
        keys = [(r["dish_id"], r["rule"]) for r in self.rows]
        return (bool(self.rows) and self.refused is None and len(set(keys)) == len(keys)
                and all(r["verdict"] in VERDICTS and self.valid(r) for r in self.rows))

    def marked(self) -> list[dict[str, str]]:
        """The well-formed marked rows, one per (dish_id, rule) (a `wrong` wins), plus every `wrong` whose only flaw
        is a malformed label_sha256 cell, recorded with MALFORMED_HASH so it keeps blocking its batch. Of two `wrong`
        rows of one (dish_id, rule) the first is kept; a second under another label_version is counted as
        unrecordable (u5), which stops the run (AC-11-110 Unrecordable `wrong`)."""
        out: dict[tuple[str, str], dict[str, str]] = {}
        for r in self.rows:
            if (r["verdict"] == "wrong" and r["dish_id"] and r["label_version"] and r["rule"] in RULES
                    and not HEX64.fullmatch(r["label_sha256"])):
                r = {**r, "label_sha256": MALFORMED_HASH}
            if r["verdict"] in VERDICTS and self.valid(r):
                key = (r["dish_id"], r["rule"])
                if key not in out or (r["verdict"] == "wrong" and out[key]["verdict"] != "wrong"):
                    out[key] = r
        return list(out.values())


def _db_state(conn) -> tuple[set[tuple[str, str]], dict[tuple[str, str], tuple[str, str]],
                             set[tuple[str, str, str]], Counter]:
    """(recorded `wrong` batches, stored (dish, rule) -> (label_version, label_sha256), candidate (label_version,
    rule, dish_id), candidates per (label_version, rule))."""
    blocked = {(v, r) for v, r in conn.execute(
        "select distinct label_version, rule from raw.dietary_label_reviews where verdict = 'wrong'")}
    stored = {(d, r): (v, h) for d, r, v, h in conn.execute(
        "select dish_id, rule, label_version, label_sha256 from raw.dietary_claude_labels")}
    cands = candidates(conn)
    return (blocked, stored, {(c["label_version"], c["rule"], c["dish_id"]) for c in cands},
            Counter((c["label_version"], c["rule"]) for c in cands))


def gate(label_dir: Path, database_url: str | None = None) -> tuple[list[dict[str, Any]], list[dict[str, Any]], Step]:
    """The gate of `flavor-pipeline run` / `stage`. Returns (verdict rows for raw.dietary_label_reviews, approval
    rows for raw.dietary_label_batch_approvals, report step).

    Recording: every marked row (`ok` or `wrong`) of every review file spot_check_claude_labels*.csv in the folder
    (git-ignored paths only), review_id = the file's sha256. Gate, per file and batch (label_version, rule R): an
    approval only with the database, when every row of the file is marked, R has at least min(K, candidates of R)
    rows, every R row's label_sha256 equals the stored row and that row is still a candidate, and no R row is
    `wrong`. Block: a batch with a `wrong` in any file of this run or recorded in the database is never approved.
    Unrecordable `wrong` (#436): while any `wrong` row cannot be stored (ReviewFile.unrecordable), no batch is
    approved, status `unrecordable_wrongs`; the recordable verdict rows are still returned."""
    label_dir = Path(label_dir)
    files = sorted(label_dir.glob(REVIEW_GLOB)) if label_dir.is_dir() else []
    now = utc_now()
    reviews_in = [ReviewFile(p) for p in files]
    verdicts: list[dict[str, Any]] = []
    run_blocked: set[tuple[str, str]] = set()
    notes: dict[str, Any] = {"files": [{"file": rv.path.name, "rows": len(rv.rows), "complete": rv.complete,
                                        **({"refused": rv.refused} if rv.refused else {})} for rv in reviews_in]}
    for rv in reviews_in:
        for r in rv.rows:
            if r["verdict"] == "wrong" and r["label_version"] and r["rule"] in RULES:
                run_blocked.add((r["label_version"], r["rule"]))
        if rv.refused:
            continue
        for r in rv.marked():
            verdicts.append({"dish_id": r["dish_id"], "rule": r["rule"], "label_version": r["label_version"],
                             "label_sha256": r["label_sha256"], "verdict": r["verdict"], "review_id": rv.review_id,
                             "review_file": rv.path.name, "recorded_at": now, "source": SOURCE})
    approvals: list[dict[str, Any]] = []
    status = "no_review_file" if not files else "approved_none"
    batches: dict[str, str] = {}
    # [safety] #436 (AC-11-110 Unrecordable `wrong`): a `wrong` the gate cannot store would block only during this
    # run, so while any is left the run approves no batch at all (with or without a database URL) and stops
    unrecordable = [u for rv in reviews_in for u in rv.unrecordable]
    notes.update(unrecordable_wrong_rows=len(unrecordable), unrecordable=unrecordable)
    if unrecordable:
        status = UNRECORDABLE
    elif files and not database_url:
        status = "database_required"
    elif files:
        try:
            with _connect(database_url) as conn:
                if not all(_has(conn, t) for t in (LABELS_TABLE, REVIEWS_TABLE, CLAUDE_MODEL, INPUTS_MODEL)):
                    raise ClaudeLabelError("tables or models missing")
                db_blocked, stored, cand_keys, cand_count = _db_state(conn)
        except Exception as e:  # [safety] anything unreadable approves nothing
            status = "database_required"
            notes["database_error"] = type(e).__name__
        else:
            seen: set[tuple[str, str, str]] = set()
            for rv in reviews_in:
                groups: dict[tuple[str, str], list[dict[str, str]]] = defaultdict(list)
                for r in rv.rows:
                    groups[(r["label_version"], r["rule"])].append(r)
                for (version, rule), rows in sorted(groups.items()):
                    key = f"{version} {rule} ({rv.path.name})"
                    if (version, rule) in db_blocked or (version, rule) in run_blocked:
                        batches[key] = "blocked_by_wrong"
                    elif not rv.complete:
                        batches[key] = "file_incomplete_or_refused"
                    elif len(rows) < min(K, cand_count.get((version, rule), 0)) or not rows:
                        batches[key] = "too_few_rows"
                    elif any(stored.get((r["dish_id"], rule)) != (version, r["label_sha256"])
                             or (version, rule, r["dish_id"]) not in cand_keys for r in rows):
                        batches[key] = "label_changed_or_not_a_candidate"
                    else:
                        batches[key] = "approved"
                        if (version, rule, rv.review_id) not in seen:
                            seen.add((version, rule, rv.review_id))
                            approvals.append({"label_version": version, "rule": rule, "review_id": rv.review_id,
                                              "n_checked": len(rows), "approved_at": now})
            status = "approved" if approvals else "approved_none"
    notes.update(status=status, batches=batches, verdicts_recorded=len(verdicts), approvals=len(approvals),
                 requirement=f"a rule's `compatible` labels apply only after min({K}, candidates) checked rows with "
                             f"0 wrong; {upper_bound_text(K)} (95 % upper bound)")
    return verdicts, approvals, Step(SOURCE, "claude_label_gate", len(verdicts), len(approvals), notes=notes)


def unrecordable_lines(notes: Mapping[str, Any]) -> list[str]:
    """AC-11-110 Unrecordable `wrong`: "unrecordable wrong rows: N" (also for N = 0), then one line per row: the file
    name, the line as an editor shows it (not for (u6)), the case tag and the reason. Never a dish name."""
    rows = list(notes.get("unrecordable") or [])
    out = [f"unrecordable wrong rows: {len(rows)}"]
    for u in rows:
        where = u["file"] if u.get("line") is None else f"{u['file']} line {u['line']}"
        reason = u.get("reason") or UNRECORDABLE_REASONS.get(u["case"], "cannot be recorded")
        out.append(f"{where} ({u['case']}): {reason}")
    if rows:
        out.append("no batch is approved while a `wrong` cannot be recorded: fix the cells or the file (AC-11-110) "
                   "and run again")
    return out


# ---------------------------------------------------------------- the report (AC-11-111)
def status_lines(url: str) -> list[str]:
    """Per batch (label_version, rule): stored rows, candidates, rows checked, n, `wrong` count, batch approved, the
    0-of-n bound; the pooled bound; the agreement of the two passes with its Wilson interval; combined_why counts;
    identical reasons; switched dishes visible to a user with only that rule before and after the labels.
    Counts only."""
    with _connect(url) as conn:
        _require(conn, LABELS_TABLE, REVIEWS_TABLE, APPROVALS_TABLE, CLAUDE_MODEL)
        def counts(q: str) -> Counter:
            return Counter(dict(conn.execute(q).fetchall()))

        stored = counts("select rule, count(*) from raw.dietary_claude_labels group by rule")
        agree = counts("select rule, count(*) from raw.dietary_claude_labels where status_a = status_b group by rule")
        identical = conn.execute(
            "select count(*) from raw.dietary_claude_labels where reason_a = reason_b").fetchone()[0]
        whys = counts("select combined_why, count(*) from intermediate.int_dietary_claude_labels group by combined_why")
        def by_batch(q: str) -> Counter:
            return Counter({(v, r): n for v, r, n in conn.execute(q).fetchall()})

        cand = (Counter((c["label_version"], c["rule"]) for c in candidates(conn)) if _has(conn, INPUTS_MODEL)
                else Counter())
        stored_b = by_batch("select label_version, rule, count(*) from raw.dietary_claude_labels "
                            "group by label_version, rule")
        wrong = by_batch("select label_version, rule, count(*) from raw.dietary_label_reviews "
                         "where verdict = 'wrong' group by label_version, rule")
        checked = by_batch("select label_version, rule, count(distinct dish_id) from raw.dietary_label_reviews "
                           "group by label_version, rule")
        # approved as the derivation sees it: the gate view's is_batch_approved (an approval row with its recorded
        # review behind it, hashes unchanged) and no recorded `wrong`
        gate_ok = {(v, r) for v, r in conn.execute(
            "select distinct label_version, rule from intermediate.int_dietary_claude_labels "
            "where is_batch_approved and not is_batch_blocked")}
        n_approved: Counter[tuple[str, str]] = Counter()
        for v, r, n in conn.execute("select label_version, rule, max(n_checked) from raw.dietary_label_batch_approvals "
                                    "group by label_version, rule"):
            if (v, r) in gate_ok and not wrong.get((v, r)):
                n_approved[(v, r)] = n
        batches = sorted(set(stored_b) | set(wrong) | set(checked) | set(n_approved),
                         key=lambda b: (RULES.index(b[1]) if b[1] in RULES else len(RULES), b[0]))
        visible: dict[str, tuple[int, int]] = {}
        if _has(conn, "intermediate.int_dietary_derived"):
            for rule, before, after in conn.execute(
                    """select x.rule,
                              count(*) filter (where x.status::text = any(%s) and x.source <> 'claude_label'),
                              count(*) filter (where x.status::text = any(%s))
                         from intermediate.int_dietary_derived x
                         join staging.stg_catalog__dishes d on d.dish_id = x.dish_id
                        where d.source = 'flavor_hunter_relabel' and d.is_draft_approved
                        group by x.rule""", (list(SHOWN), list(SHOWN))):
                visible[rule] = (before, after)
    lines = ["Claude dietary labels (#431, AC-11-111): counts only, one line per batch (label_version, rule)"]
    for rule in RULES:
        mine = [b for b in batches if b[1] == rule] or [("(no label_version)", rule)]
        for b in mine:
            version = b[0]
            n = n_approved.get(b, 0)
            if wrong.get(b):
                bound = f"{wrong[b]} wrong: batch blocked, no `compatible` label applied"
            else:
                bound = upper_bound_text(n)
            lines.append(f"  {version} {rule}: stored {stored_b.get(b, 0)}, candidates {cand.get(b, 0)}, rows "
                         f"checked {checked.get(b, 0)}, n {n}, wrong {wrong.get(b, 0)}, batch approved "
                         f"{'yes' if n else 'no'}: {bound}")
    lines.append("  " + pooled_bound_text(n_approved.values()))
    lines.append("Agreement of the two passes (share of rows with status_a = status_b, 95 % Wilson interval):")
    for rule in [*RULES, None]:
        k = sum(agree.values()) if rule is None else agree.get(rule, 0)
        total = sum(stored.values()) if rule is None else stored.get(rule, 0)
        if not total:
            lines.append(f"  {rule or 'overall'}: no rows")
            continue
        lo, hi = wilson_interval(k, total)
        lines.append(f"  {rule or 'overall'}: {k} of {total} ({100 * k / total:.1f} %, {100 * lo:.1f} % to "
                     f"{100 * hi:.1f} %)")
    lines.append("combined_why: " + ", ".join(f"{w} {whys.get(w, 0)}"
                                              for w in ("agreed", "doubt", "disagree", "evidence_missing")))
    lines.append(f"rows whose two reasons are identical: {identical}")
    lines.append("switched dishes visible to a user with only that rule (before the labels -> after):")
    for rule in RULES:
        before, after = visible.get(rule, (0, 0))
        lines.append(f"  {rule}: {before} -> {after}")
    return lines


# ---------------------------------------------------------------- command line
def main(argv: Sequence[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="python -m flavor_pipeline.label", description=__doc__.split("\n")[0])
    p.add_argument("cmd", choices=["claude-inputs", "claude-sheet", "claude-status"])
    p.add_argument("--external-dir", type=Path, default=None, help="default: the pipeline config's external dir")
    p.add_argument("--database-url", default=None, help="default: DATABASE_URL")
    p.add_argument("--seed", type=int, default=DEFAULT_SEED, help="claude-sheet: the sampling seed")
    args = p.parse_args(argv)
    if args.external_dir is None:
        from flavor_pipeline.config import load_config
        args.external_dir = load_config().external_dir
    if args.database_url is None:
        from flavor_pipeline.database import resolve_database_url
        args.database_url = resolve_database_url()
    d = Path(args.external_dir) / LABEL_DIR
    try:
        if args.cmd == "claude-inputs":
            path, dishes, pairs = write_inputs(args.database_url, d)
            print(f"claude-inputs: {dishes} dishes, {pairs} (dish, rule) pairs to label written to {path}")
            print("rule definitions: RULE_DEFINITIONS in pipeline/src/flavor_pipeline/label/dietary.py")
        elif args.cmd == "claude-sheet":
            path, rows, dishes = write_sheet(args.database_url, d, args.seed)
            print(f"claude-sheet: {rows} rows on {dishes} dishes written to {path}")
        else:
            print("\n".join(status_lines(args.database_url)))
    except ClaudeLabelError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    return 0
