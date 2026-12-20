"""One-time LLM draft of dish origins, behind an owner spot check (#210, AC-11-37, AC-11-38).

For every catalog dish DeepSeek drafts its origin kind (traditional, fusion, diaspora, modern, shared), the places
that inspired it (codes from the places table only), a 1-3 sentence factual origin story and, for a non-traditional
dish, the one-line card blurb that carries that story. Dishes in the reviewed origins seed
(data/seed/catalog/dish_origins.csv) are sent with their kind and places fixed; the model writes only their text.
The draft runs once, by hand, in the pipeline; never at request time. Its files are external data (git-ignored), in
<external dir>/llm_origins/:

  drafts.json      every kept draft: {dish_id, source = llm_draft, origin_kind, inspired_by, origin_story,
                   origin_blurb, model, prompt_version}
  spot_check.csv   a seeded sample of 100 drafts, every kind well represented, for the owner to mark `ok` or `wrong`

Every draft is checked before it is kept (origins.check_kind / check_text: kind and places follow the rules, the
text is short and neutral, names no contested origin and makes no political claim). `flavor-pipeline run` / `stage`
loads the drafts (raw.dish_origins, source llm_draft) only when the spot-check sheet is complete, matches the drafts
and has no `wrong` row (gate()); otherwise none load and the app shows no origin for those dishes.

    uv run --project pipeline python -m flavor_pipeline.origin_draft draft    # needs DATABASE_URL, DEEPSEEK_API_KEY
    uv run --project pipeline python -m flavor_pipeline.origin_draft status

The prompt carries dish facts and place names only (no user data). The API key is read from the environment and is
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
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from flavor_pipeline import native_draft, origins
from flavor_pipeline.io import utc_now
from flavor_pipeline.quality import Step

SOURCE = "llm_draft"
MODEL = native_draft.MODEL  # pinned like apps/web/src/server/ai/config.ts
API_KEY_VAR = native_draft.API_KEY_VAR
PROMPT_VERSION = "origin-v1"
DRAFT_DIR = "llm_origins"
DRAFTS_FILE = "drafts.json"
SHEET_FILE = "spot_check.csv"
SAMPLE_SIZE = 100
MIN_PER_KIND = 10
SEED = 210
DRAFT_COLUMNS = ["dish_id", "source", "origin_kind", "inspired_by", "origin_story", "origin_blurb", "model",
                 "prompt_version"]
SHEET_COLUMNS = ["dish_id", "canonical_name", "place", "region", "origin_kind", "inspired_by", "origin_story",
                 "origin_blurb", "verdict", "note"]
VERDICTS = ("ok", "wrong")

Messages = list[dict[str, str]]
Complete = native_draft.Complete


@dataclass(frozen=True)
class DishIn:
    dish_id: str
    canonical_name: str
    place_code: str | None
    place: str
    region: str
    subregion: str | None
    meal_role: str
    fixed_kind: str | None = None
    fixed_inspired_by: tuple[str, ...] = ()


# ---------------------------------------------------------------- drafting
SYSTEM = """You are a careful food writer and food historian. For each dish, say where it comes from.

"kind" is one of:
- "traditional": a dish of its place's own long-standing cooking.
- "fusion": a dish that deliberately joins the cooking of two or more places.
- "diaspora": a dish created by a migrant community in its new home, from the cooking it brought.
- "modern": a recent invention (roughly the last hundred years) within one cooking tradition.
- "shared": a dish with no single origin that can be stated as fact, eaten across several places.

Rules:
- Be factual. Write only what is widely documented; when unsure, keep the story short and general.
- If the origin of a dish is contested or claimed by more than one place, use "shared" and list the places where it
  is eaten; never pick a winner and never mention the dispute.
- Make no political statement and no statement about national identity, borders, ethnicity or who owns a dish.
- "inspired_by": the places whose cooking the dish draws on, as place codes from the list below only. Empty for
  "traditional". For "shared", at least two places, including the dish's own place when it has one. Never list the
  dish's own place for any other kind.
- "story": 1 to 3 plain sentences on where, when and how the dish came about; null if nothing is documented.
- "blurb": null for "traditional". Otherwise one line of at most 25 words that tells the dish's story while saying
  what is on the plate, for example: "Okinawa's 1980s take on Tex-Mex: spiced taco beef, lettuce, tomato and cheese
  piled on hot rice."
- Tone: neutral and specific, like a good menu note. No "you", "we" or "our"; no "exotic", "authentic", "strange",
  "weird" or "surprisingly".
- When a dish arrives with "kind" and "inspired_by" already set, keep them exactly and write only its story and blurb.

Place codes (code: name), the only ones you may use:
{places}

Answer with JSON only: {{"dishes": [{{"id": <id>, "kind": <kind>, "inspired_by": [<code>, ...],
"story": <string or null>, "blurb": <string or null>}}]}}."""


def build_messages(batch: Sequence[DishIn], places: Mapping[str, str]) -> Messages:
    place_list = "\n".join(f"{c}: {n}" for c, n in sorted(places.items()))
    lines: list[dict[str, Any]] = []
    for i, d in enumerate(batch, start=1):
        line: dict[str, Any] = {"id": i, "dish": d.canonical_name, "place": d.place, "place_code": d.place_code,
                                "area": d.subregion, "cuisine_region": d.region, "course": d.meal_role}
        if d.fixed_kind:
            line.update(kind=d.fixed_kind, inspired_by=list(d.fixed_inspired_by))
        lines.append(line)
    return [{"role": "system", "content": SYSTEM.format(places=place_list)},
            {"role": "user", "content": json.dumps({"dishes": lines}, ensure_ascii=False)}]


def _text(v: Any) -> str | None:
    return v.strip() or None if isinstance(v, str) else None


def draft(dishes: Sequence[DishIn], complete: Complete, places: Mapping[str, str],
          batch_size: int = 20) -> tuple[list[dict[str, Any]], Step]:
    rows: list[dict[str, Any]] = []
    dropped: Counter[str] = Counter()
    for start in range(0, len(dishes), batch_size):
        batch = dishes[start:start + batch_size]
        try:
            answers = complete(build_messages(batch, places)).get("dishes") or []
        except Exception:  # one failed batch drops its dishes; they stay without an origin
            dropped["batch_failed"] += len(batch)
            continue
        for a in answers if isinstance(answers, list) else []:
            i = a.get("id") if isinstance(a, dict) else None
            if not isinstance(i, int) or not 1 <= i <= len(batch):
                dropped["unknown_id"] += 1
                continue
            dish = batch[i - 1]
            kind = (a.get("kind") or "").strip().lower() if isinstance(a.get("kind"), str) else None
            raw_codes = a.get("inspired_by") if isinstance(a.get("inspired_by"), list) else []
            codes = [c.strip().upper() for c in raw_codes if isinstance(c, str) and c.strip()]
            story, blurb = _text(a.get("story")), _text(a.get("blurb"))
            if dish.fixed_kind and (kind != dish.fixed_kind or sorted(codes) != sorted(dish.fixed_inspired_by)):
                dropped["kind_differs_from_seed"] += 1
                continue
            why = (origins.check_kind(kind, codes, dish.place_code, places)
                   or origins.check_text(kind, story, blurb))
            if why:
                dropped[why] += 1
                continue
            rows.append({"dish_id": dish.dish_id, "source": SOURCE, "origin_kind": kind, "inspired_by": codes,
                         "origin_story": story, "origin_blurb": blurb, "model": MODEL,
                         "prompt_version": PROMPT_VERSION})
    rows = list({r["dish_id"]: r for r in rows}.values())  # one draft per dish
    rows.sort(key=lambda r: r["dish_id"])
    step = Step(SOURCE, "origin_drafts", len(dishes), len(rows), dropped=dict(sorted(dropped.items())),
                notes={"by_kind": dict(sorted(Counter(r["origin_kind"] for r in rows).items()))})
    return rows, step


# ---------------------------------------------------------------- spot check
def _quotas(sizes: Mapping[str, int], n: int, minimum: int) -> dict[str, int]:
    """Every kind gets up to `minimum` rows (the rare kinds are what most needs checking), the rest proportional."""
    kinds = sorted(sizes)
    n = min(n, sum(sizes.values()))
    base = {k: min(minimum, sizes[k]) for k in kinds}
    if sum(base.values()) >= n:
        q = dict.fromkeys(kinds, 0)
        while sum(q.values()) < n:
            for k in kinds:
                if q[k] < sizes[k] and sum(q.values()) < n:
                    q[k] += 1
        return q
    spare = {k: sizes[k] - base[k] for k in kinds}
    rest, total = n - sum(base.values()), sum(spare.values())
    exact = {k: spare[k] * rest / total for k in kinds}
    q = {k: base[k] + math.floor(exact[k]) for k in kinds}
    for k in sorted(kinds, key=lambda k: (-(exact[k] % 1), k))[: n - sum(q.values())]:
        q[k] += 1
    return q


def _sheet_key(r: Mapping[str, Any]) -> tuple[str, str, str, str, str]:
    codes = r["inspired_by"] if isinstance(r["inspired_by"], str) else ";".join(r["inspired_by"])
    return (r["dish_id"], r["origin_kind"], codes, r["origin_story"] or "", r["origin_blurb"] or "")


def spot_check_rows(drafts: Sequence[dict[str, Any]], dishes: Sequence[DishIn], n: int = SAMPLE_SIZE,
                    seed: int = SEED) -> list[dict[str, Any]]:
    """Seeded sample of n drafts: every kind at least MIN_PER_KIND times (or all of it), the rest proportional."""
    by_id = {d.dish_id: d for d in dishes}
    strata: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in sorted(drafts, key=lambda r: r["dish_id"]):
        strata[r["origin_kind"]].append(r)
    quota = _quotas({k: len(v) for k, v in strata.items()}, n, MIN_PER_KIND)
    rng = random.Random(seed)  # noqa: S311 (a reproducible sample, not a secret)
    picked: list[dict[str, Any]] = []
    for k in sorted(strata):
        picked += rng.sample(strata[k], quota[k])
    out = []
    for r in sorted(picked, key=lambda r: r["dish_id"]):
        d = by_id[r["dish_id"]]
        out.append({"dish_id": d.dish_id, "canonical_name": d.canonical_name, "place": d.place, "region": d.region,
                    "origin_kind": r["origin_kind"], "inspired_by": ";".join(r["inspired_by"]),
                    "origin_story": r["origin_story"] or "", "origin_blurb": r["origin_blurb"] or "",
                    "verdict": "", "note": ""})
    return out


def gate(draft_dir: Path) -> tuple[list[dict[str, Any]], Step]:
    """Approved drafts to load: all of them after a complete, matching spot check with no `wrong`; else none."""
    drafts_path, sheet_path = draft_dir / DRAFTS_FILE, draft_dir / SHEET_FILE
    drafts: list[dict[str, Any]] = (json.loads(drafts_path.read_text(encoding="utf-8"))
                                    if drafts_path.exists() else [])
    notes: dict[str, Any] = {}

    def result(status: str, rows: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], Step]:
        notes["status"] = status
        return rows, Step(SOURCE, "origin_draft_gate", len(drafts), len(rows), notes=notes)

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
    drafted = {_sheet_key(r) for r in drafts}
    if any(_sheet_key(r) not in drafted for r in sheet):
        return result("spot_check_does_not_match_drafts", [])
    wrong = verdicts.count("wrong")
    notes["spot_check"] = {"checked": len(sheet), "wrong": wrong,
                           "upper_bound_95": round(1 - 0.05 ** (1 / len(sheet)), 4) if not wrong else None}
    if wrong:
        return result("spot_check_failed", [])
    return result("approved", [{c: r[c] for c in DRAFT_COLUMNS} for r in drafts])


# ---------------------------------------------------------------- command line
def inputs_from_db(url: str) -> tuple[list[DishIn], dict[str, str]]:
    """Every catalog dish (with its seeded kind, if any) and the places table, from the last build on this database."""
    import psycopg

    with psycopg.connect(url) as conn:
        places = dict(conn.execute("select iso2, display_name from marts.dim_place order by iso2").fetchall())
        rows = conn.execute(
            """select d.dish_id, d.canonical_name, d.country_code, coalesce(p.display_name, d.region), d.region,
                      d.subregion, d.meal_role, o.origin_kind,
                      coalesce(array(select jsonb_array_elements_text(o.inspired_by)), '{}')
                 from marts.dim_dish d
                 left join marts.dim_place p on p.iso2 = d.country_code
                 left join raw.dish_origins o on o.dish_id = d.dish_id and o.source = %s
                order by d.dish_id""", (origins.SEED_SOURCE,)).fetchall()
    return [DishIn(*r[:7], fixed_kind=r[7], fixed_inspired_by=tuple(r[8])) for r in rows], places


def _write_sheet(path: Path, rows: list[dict[str, Any]]) -> None:
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=SHEET_COLUMNS)
        w.writeheader()
        w.writerows(rows)


def main(argv: Sequence[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="python -m flavor_pipeline.origin_draft", description=__doc__.split("\n")[0])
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
    api_key = os.environ.get(API_KEY_VAR)
    if not api_key:
        raise SystemExit(f"{API_KEY_VAR} is not set")
    from flavor_pipeline.database import resolve_database_url
    dishes, places = inputs_from_db(args.database_url or resolve_database_url())
    rows, step = draft(dishes, native_draft.deepseek(api_key), places)
    d.mkdir(parents=True, exist_ok=True)
    (d / DRAFTS_FILE).write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
    _write_sheet(d / SHEET_FILE, spot_check_rows(rows, dishes))
    print(f"{utc_now()}: {step.rows_out} drafts for {step.rows_in} dishes ({step.dropped}); "
          f"mark every row of {d / SHEET_FILE} ok or wrong")
    return 0


if __name__ == "__main__":
    sys.exit(main())
