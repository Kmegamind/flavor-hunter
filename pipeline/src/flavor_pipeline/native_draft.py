"""One-time LLM draft of native names, behind a human spot-check gate (#175, AC-11-07, AC-08-21, AC-08-22).

For catalog dishes that still have no Wikidata native name after a build, DeepSeek drafts the dish's name in the
main language of its place, with a BCP 47 tag. The draft runs once, by hand, in the pipeline; never at request
time. Its files are external data (git-ignored), in <external dir>/llm_native_names/:

  drafts.json      every kept draft: {dish_id, source = llm_draft, lang, native_name, model, prompt_version}
  spot_check.csv   a seeded sample stratified by cuisine region, for a person to mark each row `ok` or `wrong`

Kept drafts follow the native-name rule (AC-08-22): the script matches the tag and the name differs from the
English one. `flavor-pipeline run` / `stage` loads the drafts (raw.native_name_drafts -> dish_search_names) only
when the spot-check sheet is complete, matches the drafts and has no `wrong` row (gate()); otherwise none load.
Wikidata names always take priority (AC-08-21): only dishes without one are drafted.

    uv run --project pipeline python -m flavor_pipeline.native_draft draft    # needs DATABASE_URL, DEEPSEEK_API_KEY
    uv run --project pipeline python -m flavor_pipeline.native_draft status

The prompt carries dish names and places only (no user data). The API key is read from the environment and is
never printed or written.
"""

import argparse
import csv
import json
import math
import os
import random
import sys
from collections import Counter, defaultdict
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from flavor_pipeline import scripts
from flavor_pipeline.fetch.http import Transport, request_json, urllib_transport
from flavor_pipeline.io import utc_now
from flavor_pipeline.normalize import key
from flavor_pipeline.quality import Step

SOURCE = "llm_draft"
# Pinned like apps/web/src/server/ai/config.ts (AI_MODEL_ID, DEEPSEEK_BASE_URL)
MODEL = "deepseek-flash"
BASE_URL = "https://api.deepseek.com"
API_KEY_VAR = "DEEPSEEK_API_KEY"
PROMPT_VERSION = "native-name-v1"
DRAFT_DIR = "llm_native_names"
DRAFTS_FILE = "drafts.json"
SHEET_FILE = "spot_check.csv"
SAMPLE_SIZE = 100
SEED = 175
DRAFT_COLUMNS = ["dish_id", "source", "lang", "native_name", "model", "prompt_version"]
SHEET_COLUMNS = ["dish_id", "canonical_name", "place", "region", "lang", "native_name", "verdict", "note"]
VERDICTS = ("ok", "wrong")

Messages = list[dict[str, str]]
Complete = Callable[[Messages], dict[str, Any]]


@dataclass(frozen=True)
class DishIn:
    dish_id: str
    canonical_name: str
    place: str
    region: str


# ---------------------------------------------------------------- drafting
SYSTEM = (
    "You are a food linguist. For each dish, give its usual name in the main language of its place of origin, "
    "written in that language's own script (for example Thai script for Thai, Hangul for Korean, Chinese "
    "characters for Chinese), with the BCP 47 language tag of that name (for example th, ko, zh-Hant, ja). "
    "If the dish's usual name in its place is the English name itself, or you are not sure, return null for both. "
    'Answer with JSON only: {"dishes": [{"id": <id>, "native_name": <string or null>, "lang": <tag or null>}]}.'
)


def build_messages(batch: Sequence[DishIn]) -> Messages:
    lines = [{"id": i, "dish": d.canonical_name, "place": d.place} for i, d in enumerate(batch, start=1)]
    return [{"role": "system", "content": SYSTEM},
            {"role": "user", "content": json.dumps({"dishes": lines}, ensure_ascii=False)}]


def deepseek(api_key: str, transport: Transport = urllib_transport) -> Complete:
    """Chat-completions call in JSON mode (same settings as apps/web/src/server/ai/deepseek.ts)."""
    def complete(messages: Messages) -> dict[str, Any]:
        body = json.dumps({"model": MODEL, "messages": messages, "response_format": {"type": "json_object"},
                           "thinking": {"type": "disabled"}, "max_tokens": 2000, "stream": False}).encode()
        res = request_json(f"{BASE_URL}/chat/completions", data=body, timeout=120, retries=3, transport=transport,
                           headers={"Content-Type": "application/json", "Authorization": f"Bearer {api_key}"})
        return json.loads(res["choices"][0]["message"]["content"])
    return complete


def draft(dishes: Sequence[DishIn], complete: Complete, batch_size: int = 20) -> tuple[list[dict[str, Any]], Step]:
    rows: list[dict[str, Any]] = []
    dropped: Counter[str] = Counter()
    for start in range(0, len(dishes), batch_size):
        batch = dishes[start:start + batch_size]
        try:
            answers = complete(build_messages(batch)).get("dishes") or []
        except Exception:  # one failed batch drops its dishes; they stay without a draft
            dropped["batch_failed"] += len(batch)
            continue
        for a in answers if isinstance(answers, list) else []:
            i = a.get("id") if isinstance(a, dict) else None
            if not isinstance(i, int) or not 1 <= i <= len(batch):
                dropped["unknown_id"] += 1
                continue
            dish, name, lang = batch[i - 1], (a.get("native_name") or "").strip(), scripts.bcp47(a.get("lang"))
            if not name or not lang:
                dropped["no_native_name"] += 1
            elif key(name) == key(dish.canonical_name):
                dropped["same_as_english_name"] += 1
            elif not scripts.script_matches(name, lang):
                dropped["script_does_not_match_language"] += 1
            else:
                rows.append({"dish_id": dish.dish_id, "source": SOURCE, "lang": lang, "native_name": name,
                             "model": MODEL, "prompt_version": PROMPT_VERSION})
    rows = list({r["dish_id"]: r for r in rows}.values())  # one draft per dish
    rows.sort(key=lambda r: r["dish_id"])
    step = Step(SOURCE, "native_name_drafts", len(dishes), len(rows), dropped=dict(sorted(dropped.items())))
    return rows, step


# ---------------------------------------------------------------- spot check
def spot_check_rows(drafts: Sequence[dict[str, Any]], dishes: Sequence[DishIn], n: int = SAMPLE_SIZE,
                    seed: int = SEED) -> list[dict[str, Any]]:
    """Seeded sample of n drafts, stratified by region: every region at least once, the rest proportional."""
    by_id = {d.dish_id: d for d in dishes}
    strata: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in sorted(drafts, key=lambda r: r["dish_id"]):
        strata[by_id[r["dish_id"]].region].append(r)
    n = min(n, len(drafts))
    rng = random.Random(seed)  # noqa: S311 (a reproducible sample, not a secret)
    quota = {s: 1 for s in strata} if n >= len(strata) else {}
    rest = n - sum(quota.values())
    total = sum(len(v) for v in strata.values())
    shares = sorted(strata, key=lambda s: (-(len(strata[s]) * rest / total) % 1, s))
    for s in strata:
        quota[s] = quota.get(s, 0) + math.floor(len(strata[s]) * rest / total)
    for s in shares[: n - sum(quota.values())]:
        quota[s] += 1
    picked: list[dict[str, Any]] = []
    for s in sorted(strata):
        picked += rng.sample(strata[s], min(quota[s], len(strata[s])))
    out = []
    for r in sorted(picked, key=lambda r: r["dish_id"]):
        d = by_id[r["dish_id"]]
        out.append({"dish_id": d.dish_id, "canonical_name": d.canonical_name, "place": d.place, "region": d.region,
                    "lang": r["lang"], "native_name": r["native_name"], "verdict": "", "note": ""})
    return out


def gate(draft_dir: Path) -> tuple[list[dict[str, Any]], Step]:
    """Approved drafts to load: all of them after a complete, matching spot check with no `wrong`; else none."""
    drafts_path, sheet_path = draft_dir / DRAFTS_FILE, draft_dir / SHEET_FILE
    drafts: list[dict[str, Any]] = (json.loads(drafts_path.read_text(encoding="utf-8"))
                                    if drafts_path.exists() else [])
    notes: dict[str, Any] = {}

    def result(status: str, rows: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], Step]:
        notes["status"] = status
        return rows, Step(SOURCE, "native_name_draft_gate", len(drafts), len(rows), notes=notes)

    if not drafts:
        return result("no_drafts", [])
    if not sheet_path.exists():
        return result("spot_check_missing", [])
    with sheet_path.open(newline="", encoding="utf-8") as f:
        sheet = list(csv.DictReader(f))
    verdicts = [(r.get("verdict") or "").strip().lower() for r in sheet]
    if not sheet or any(v not in VERDICTS for v in verdicts):
        notes["unmarked_rows"] = sum(1 for v in verdicts if v not in VERDICTS)
        return result("spot_check_incomplete", [])
    drafted = {(r["dish_id"], r["lang"], r["native_name"]) for r in drafts}
    if any((r["dish_id"], r["lang"], r["native_name"]) not in drafted for r in sheet):
        return result("spot_check_does_not_match_drafts", [])
    wrong = verdicts.count("wrong")
    notes["spot_check"] = {"checked": len(sheet), "wrong": wrong,
                           "upper_bound_95": round(1 - 0.05 ** (1 / len(sheet)), 4) if not wrong else None}
    if wrong:
        return result("spot_check_failed", [])
    return result("approved", [{c: r[c] for c in DRAFT_COLUMNS} for r in drafts])


# ---------------------------------------------------------------- command line
def candidates_from_db(url: str) -> list[DishIn]:
    """Catalog dishes with no Wikidata native search name, from the last `dbt build` on this database."""
    import psycopg

    with psycopg.connect(url) as conn:
        rows = conn.execute(
            """select d.dish_id, d.canonical_name, coalesce(p.display_name, d.region), d.region
                 from marts.dim_dish d
                 left join marts.dim_place p on p.iso2 = d.country_code
                where not exists (select 1 from marts.dish_search_names s
                                   where s.dish_id = d.dish_id and s.kind = 'native' and s.source = 'wikidata')
                order by d.dish_id""").fetchall()
    return [DishIn(*r) for r in rows]


def _write_sheet(path: Path, rows: list[dict[str, Any]]) -> None:
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=SHEET_COLUMNS)
        w.writeheader()
        w.writerows(rows)


def main(argv: Sequence[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="python -m flavor_pipeline.native_draft", description=__doc__.split("\n")[0])
    p.add_argument("cmd", choices=["draft", "status"])
    p.add_argument("--external-dir", type=Path, default=None, help="default: the pipeline config's external dir")
    p.add_argument("--database-url", default=None, help="default: DATABASE_URL")
    args = p.parse_args(argv)
    if args.external_dir is None:
        from flavor_pipeline.config import load_config
        args.external_dir = load_config().external_dir
    d = args.external_dir / DRAFT_DIR
    if args.cmd == "status":
        _, step = gate(d)
        print(json.dumps({"rows_in": step.rows_in, "rows_out": step.rows_out, **step.notes}, indent=2))
        return 0
    if (d / DRAFTS_FILE).exists():
        raise SystemExit(f"{d / DRAFTS_FILE}: drafts already exist; the draft runs once (delete the folder to redo)")
    from flavor_pipeline.database import resolve_database_url
    api_key = os.environ.get(API_KEY_VAR)
    if not api_key:
        raise SystemExit(f"{API_KEY_VAR} is not set")
    dishes = candidates_from_db(args.database_url or resolve_database_url())
    rows, step = draft(dishes, deepseek(api_key))
    d.mkdir(parents=True, exist_ok=True)
    (d / DRAFTS_FILE).write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
    _write_sheet(d / SHEET_FILE, spot_check_rows(rows, dishes))
    print(f"{utc_now()}: {step.rows_out} drafts for {step.rows_in} dishes ({step.dropped}); "
          f"mark every row of {d / SHEET_FILE} ok or wrong")
    return 0


if __name__ == "__main__":
    sys.exit(main())
