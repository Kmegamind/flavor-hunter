"""Study export for the model study (11): random study ids only, no free text (#107, AC-09-17).

`flavor-pipeline export-study --out <file>` writes one `flavor-hunter-eval-export/1` JSON document, the format the
web app's offline scorer validates (apps/web/src/engine/eval/export.ts, #99; docs/research/model-evaluation-plan.md
§3):

  engine_config    the active engine_config row (or the version named with --engine-version)
  region_priors    public.region_priors
  places           iso2 and cuisine_region from public.places
  dishes           the published catalog (public.dishes + dish_dietary), statuses unchanged, plus country_code and
                   the Wikidata language-edition count (wd_sitelinks) of the dish's best Wikidata match
  participants     rating-study raters (study_participants + study_profiles), keyed by their random study_id
  ratings          study_ratings, with the sample group each dish came from
  app_users        app users' onboarding answers (secondary temporal set, plan §3.3)
  app_feedback     their post-meal feedback answers that still stand
  app_signals      their taste signals that still stand

Who is in it and how they are named:
- Rating-study raters already have a random study id (gen_random_uuid at consent) and no account; it is copied.
  Withdrawn raters have no rows left (AC-11-33), so they cannot appear.
- App users get a fresh random id (uuid4) for this one export. The user_id -> study id mapping lives only in memory
  while the export runs and is never written, so two exports cannot be joined and nothing links an id back.

What is never in it: user_id, email, display name, row ids, and anything a person typed: skip terms, annotation
notes, custom dish names, event props. Every people row is built from an allow-list (ALLOWED_FIELDS), and
check_export() refuses the finished document if a column outside it, an email address or a real user id appears.

The output is a build artefact: outside the repo, or in a git-ignored folder (default data/staging/model_eval/).
"""

import json
import re
import shutil
import subprocess
import uuid
from collections.abc import Callable, Iterable, Mapping
from pathlib import Path

from flavor_pipeline.database import REPO_ROOT
from flavor_pipeline.export_catalog import DIETARY_RULES, FLAVOUR_DIMENSIONS, write_json

EXPORT_FORMAT = "flavor-hunter-eval-export/1"
DEFAULT_OUT = REPO_ROOT / "data" / "staging" / "model_eval" / "study-export.json"

# Same names and order as HEAT_LEVELS and NUMBING_SETTINGS in apps/web/src/engine/types.ts; user_heat stores the index.
HEAT_LEVELS = ("not_spicy", "mild", "medium", "hot", "extra_hot")
NUMBING_SETTINGS = ("no_numbing", "a_little", "bring_the_tingle")

# The only columns a people row may carry. No identity column, no typed text (AC-09-17).
ALLOWED_FIELDS: dict[str, frozenset[str]] = {
    "participants": frozenset({"study_id", "consent_at", "status", "homes", "favourites", "rules", "heat",
                               "numbing", "onboarding_done_at", "completed_at", "sample_seed"}),
    "ratings": frozenset({"study_id", "dish_id", "eaten", "rating", "would_try", "group"}),
    "app_users": frozenset({"study_id", "onboarding_completed_at", "homes", "favourites", "rules", "heat",
                            "numbing"}),
    "app_feedback": frozenset({"study_id", "dish_id", "rating", "reasons", "eaten_at", "answered_at"}),
    "app_signals": frozenset({"study_id", "kind", "dish_id", "dimension", "source", "created_at"}),
}
EMAIL = re.compile(r"[^@\s]+@[^@\s]+\.[A-Za-z]{2,}")


class StudyExportError(ValueError):
    """The data cannot be exported safely or completely; nothing is written."""


# ------------------------------------------------------------------------------------------------ building


def _iso(v) -> str | None:
    return None if v is None else v if isinstance(v, str) else v.isoformat()


def _dishes(dishes: Iterable[Mapping], dietary: Iterable[tuple[str, str, str]]) -> list[dict]:
    """Catalog rows in the scorer's shape. Statuses are copied unchanged; an incomplete catalog stops the export."""
    by_id = {d["dish_id"]: d for d in dishes}
    if not by_id:
        raise StudyExportError("no dishes in public.dishes: publish the catalog first")
    statuses: dict[str, dict[str, str]] = {k: {} for k in by_id}
    for dish_id, rule, status in dietary:
        if dish_id not in statuses or rule not in DIETARY_RULES or rule in statuses[dish_id]:
            raise StudyExportError(f"dish_dietary row {dish_id!r} / {rule!r} is unknown or duplicated")
        statuses[dish_id][rule] = status
    incomplete = sorted(k for k, v in statuses.items() if len(v) != len(DIETARY_RULES))
    if incomplete:
        raise StudyExportError(f"{len(incomplete)} dishes have missing rules in dish_dietary, e.g. {incomplete[:5]}")
    out = []
    for dish_id in sorted(by_id):
        d = by_id[dish_id]
        out.append({
            **{k: d[k] for k in ("dish_id", "concept_id", "source", "batch", "canonical_name", "variant_label",
                                 "region", "subregion", "country_code", "meal_role", "is_gated",
                                 "is_eligible_after_consensus", "rating_source", "label_version",
                                 "hidden_ingredient_risks", "flavour_grammar", "numbing_level", "make_time_min",
                                 "home_make_difficulty", "eat_out_us", "wd_sitelinks")},
            "flavour": {k: None if d[k] is None else float(d[k]) for k in FLAVOUR_DIMENSIONS},
            "dietary": {rule: statuses[dish_id][rule] for rule in DIETARY_RULES},
        })
    return out


def _sample_groups(sample) -> dict[str, str]:
    return {s["dish_id"]: s["group"] for s in sample or [] if isinstance(s, Mapping) and "dish_id" in s}


def _named(levels: tuple[str, ...], v) -> str | None:
    """A heat or numbing value as the engine's name: user_heat stores an index, study_profiles the name."""
    if v is None or isinstance(v, str):
        return v
    return levels[v]


def build_study_export(data: Mapping, test_study_ids: Iterable[str] = (),
                       new_id: Callable[[], str] = lambda: str(uuid.uuid4())) -> dict:
    """The export document from raw rows (see read_study_data). Raises StudyExportError instead of guessing."""
    ec = data.get("engine_config")
    if not ec:
        raise StudyExportError("no engine_config row: publish the catalog (it activates the seed config) first")

    participants = sorted(data["participants"], key=lambda p: (_iso(p["consent_at"]), str(p["study_id"])))
    rater_ids = {str(p["study_id"]) for p in participants}
    tests = {str(t) for t in test_study_ids}
    unknown = sorted(tests - rater_ids)
    if unknown:
        raise StudyExportError(f"--test-study-id {unknown} is not a participant (typo, or withdrawn)")
    groups = {str(p["study_id"]): _sample_groups(p.get("sample")) for p in participants}

    pseudonym: dict[str, str] = {}  # app user_id -> random id for this export only; never written
    for u in data["app_users"]:
        pseudonym[str(u["user_id"])] = sid = new_id()
        if sid in rater_ids:
            raise StudyExportError("a random app id collided with a study id; run the export again")

    def app_id(row: Mapping) -> str:
        try:
            return pseudonym[str(row["user_id"])]
        except KeyError:
            raise StudyExportError("an app feedback or signal row belongs to an app user without a profile") from None

    doc = {
        "format": EXPORT_FORMAT,
        "engine_config": {"version": ec["version"], "config": ec["config"]},
        "region_priors": [{k: r[k] for k in ("region", "meal_group", "dimension", "prior_mean", "prior_sd")}
                          for r in data["region_priors"]],
        "places": [{"iso2": p["iso2"], "cuisine_region": p["cuisine_region"]} for p in data["places"]],
        "dishes": _dishes(data["dishes"], data["dietary"]),
        "participants": [{
            "study_id": str(p["study_id"]),
            "consent_at": _iso(p["consent_at"]),
            "status": "test" if str(p["study_id"]) in tests else "completed",
            "homes": list(p.get("homes") or []),
            "favourites": list(p.get("favourites") or []),
            "rules": list(p.get("rules") or []),
            "heat": p.get("heat"),
            "numbing": p.get("numbing"),
            "onboarding_done_at": _iso(p.get("onboarding_done_at")),
            "completed_at": _iso(p.get("completed_at")),
            "sample_seed": p.get("sample_seed"),
        } for p in participants],
        "ratings": [{
            "study_id": str(r["study_id"]),
            "dish_id": r["dish_id"],
            "eaten": r["eaten"],
            "rating": r["rating"],
            "would_try": r["would_try"],
            "group": groups.get(str(r["study_id"]), {}).get(r["dish_id"]),
        } for r in sorted(data["ratings"], key=lambda r: (str(r["study_id"]), r["dish_id"]))],
        "app_users": [{
            "study_id": pseudonym[str(u["user_id"])],
            "onboarding_completed_at": _iso(u.get("onboarding_completed_at")),
            "homes": list(u.get("homes") or []),
            "favourites": list(u.get("favourites") or []),  # catalog dishes only: a custom dish name is typed text
            "rules": list(u.get("rules") or []),
            "heat": _named(HEAT_LEVELS, u.get("heat")),
            "numbing": _named(NUMBING_SETTINGS, u.get("numbing")),
        } for u in data["app_users"]],
        "app_feedback": [{
            "study_id": app_id(f),
            "dish_id": f["dish_id"],
            "rating": f["rating"],
            "reasons": list(f.get("reasons") or []),
            "eaten_at": _iso(f["eaten_at"]),
            "answered_at": _iso(f["answered_at"]),
        } for f in data["app_feedback"]],
        "app_signals": [{
            "study_id": app_id(s),
            "kind": s["kind"],
            "dish_id": s["dish_id"],
            "dimension": s["dimension"],
            "source": s["source"],
            "created_at": _iso(s["created_at"]),
        } for s in data["app_signals"]],
    }
    # App rows are sorted by their random id, so the row order says nothing about the user.
    doc["app_users"].sort(key=lambda u: u["study_id"])
    doc["app_feedback"].sort(key=lambda f: (f["study_id"], f["answered_at"] or "", f["dish_id"]))
    doc["app_signals"].sort(key=lambda s: (s["study_id"], s["created_at"] or "", s["dish_id"]))
    check_export(doc, user_ids=pseudonym.keys())
    return doc


def check_export(doc: Mapping, user_ids: Iterable[str] = ()) -> None:
    """Refuse a document that could identify a person (AC-09-17): a column outside the allow-list in any people
    section, an email address in one, or a real user id anywhere."""
    for section, allowed in ALLOWED_FIELDS.items():
        for row in doc[section]:
            extra = sorted(set(row) - allowed)
            if extra:
                raise StudyExportError(f"{section}: column {extra} is not allowed (study ids only, no free text)")
            for v in row.values():
                for s in v if isinstance(v, list) else [v]:
                    if isinstance(s, str) and EMAIL.search(s):
                        raise StudyExportError(f"{section}: a value looks like an email address")
    ids = {str(u) for u in user_ids}
    if ids:
        text = json.dumps(doc, ensure_ascii=False, default=str)
        if any(u in text for u in ids):
            raise StudyExportError("a real user id reached the export")


# ------------------------------------------------------------------------------------------------ reading

_DISH_COLUMNS = ("dish_id", "concept_id", "source", "batch", "canonical_name", "variant_label", "region",
                 "subregion", "country_code", "meal_role", "is_gated", "is_eligible_after_consensus",
                 "rating_source", "label_version", *FLAVOUR_DIMENSIONS, "hidden_ingredient_risks",
                 "flavour_grammar", "numbing_level", "make_time_min", "home_make_difficulty", "eat_out_us")

_APP_USERS = """
select p.user_id, p.onboarding_completed_at,
       coalesce((select array_agg(h.place_code order by h.position) from public.user_homes h
                  where h.user_id = p.user_id), '{}') as homes,
       coalesce((select array_agg(f.dish_id order by f.position) from public.user_favourites f
                  where f.user_id = p.user_id and f.dish_id is not null), '{}') as favourites,
       hz.level as heat, hz.numbing,
       to_jsonb(r) as rule_row
  from public.profiles p
  left join public.user_rules r on r.user_id = p.user_id
  left join public.user_heat hz on hz.user_id = p.user_id
 order by p.user_id"""


def read_study_data(url: str, engine_version: str | None = None) -> dict:
    """Every row the export needs, read in one repeatable-read transaction. Selects name columns explicitly, so a
    column added to a people table later never reaches the export by accident."""
    import psycopg
    from psycopg import sql
    from psycopg.rows import dict_row

    with psycopg.connect(url) as c:
        c.execute("set transaction isolation level repeatable read, read only")
        cur = c.cursor(row_factory=dict_row)
        if engine_version is None:
            ec = cur.execute("select version, config from public.engine_config where is_active").fetchone()
        else:
            ec = cur.execute("select version, config from public.engine_config where version = %s",
                             (engine_version,)).fetchone()
            if ec is None:
                raise StudyExportError(f"engine_config version {engine_version!r} not found")
        dishes = cur.execute(sql.SQL(
            "select {}, (select max(x.wd_sitelinks) from public.dish_external_refs x where x.dish_id = d.dish_id "
            "and x.source = 'wikidata' and x.is_best_for_dish) as wd_sitelinks "
            "from public.dishes d where d.source is distinct from 'relabel_pending' "  # AC-11-49: never ranked
            "order by d.dish_id").format(
            sql.SQL(", ").join(sql.SQL("d.{}").format(sql.Identifier(k)) for k in _DISH_COLUMNS))).fetchall()
        data = {
            "engine_config": ec,
            "region_priors": cur.execute(
                "select region, meal_group, dimension, prior_mean, prior_sd from public.region_priors "
                "order by region, meal_group, dimension").fetchall(),
            "places": cur.execute("select iso2, cuisine_region from public.places order by iso2").fetchall(),
            "dishes": dishes,
            "dietary": c.execute(
                "select y.dish_id, y.rule, y.status::text from public.dish_dietary y "
                "join public.dishes d on d.dish_id = y.dish_id where d.source is distinct from 'relabel_pending' "
                "order by y.dish_id, y.rule").fetchall(),
            "participants": cur.execute(
                "select sp.study_id, sp.consent_at, pr.homes, pr.favourites, pr.rules, pr.heat, pr.numbing, "
                "pr.onboarding_done_at, pr.completed_at, pr.sample, pr.sample_seed "
                "from public.study_participants sp left join public.study_profiles pr using (study_id)").fetchall(),
            "ratings": cur.execute(
                "select study_id, dish_id, eaten, rating, would_try from public.study_ratings").fetchall(),
            "app_users": cur.execute(_APP_USERS).fetchall(),
            "app_feedback": cur.execute(
                "select f.user_id, m.dish_id, f.rating, f.reasons, m.eaten_at, f.answered_at "
                "from public.feedback f join public.meal_logs m on m.id = f.meal_log_id and m.user_id = f.user_id "
                "where f.undone_at is null and m.undone_at is null").fetchall(),
            "app_signals": cur.execute(
                "select user_id, kind, dish_id, dimension, source, created_at from public.user_signals "
                "where undone_at is null").fetchall(),
        }
    for u in data["app_users"]:
        row = u.pop("rule_row") or {}
        u["rules"] = [r for r in DIETARY_RULES if row.get(r) is True]
    return data


# ------------------------------------------------------------------------------------------------ writing


def check_output_path(out: Path) -> None:
    """The export must never be committed: a path inside the repo has to be git-ignored."""
    out = Path(out).resolve()
    if not out.is_relative_to(REPO_ROOT.resolve()):
        return
    git = shutil.which("git")
    if git is None:
        raise StudyExportError(f"{out} is inside the repo and git is not available to confirm it is git-ignored")
    r = subprocess.run([git, "check-ignore", "-q", str(out)], cwd=REPO_ROOT,  # noqa: S603  fixed arguments
                       capture_output=True, check=False)
    if r.returncode != 0:
        raise StudyExportError(f"{out} is inside the repo and not git-ignored: write the export to a git-ignored "
                               f"folder such as {DEFAULT_OUT.parent} or outside the repo")


def export_study(url: str, out: Path = DEFAULT_OUT, test_study_ids: Iterable[str] = (),
                 engine_version: str | None = None) -> dict:
    """Read, build, check, write atomically. Returns counts only (no ids)."""
    out = Path(out)
    check_output_path(out)
    doc = build_study_export(read_study_data(url, engine_version), test_study_ids)
    write_json(doc, out)
    counts = {k: len(doc[k]) for k in ("participants", "ratings", "app_users", "app_feedback", "app_signals", "dishes")}
    return {"out": str(out), **counts, "engine_version": doc["engine_config"]["version"]}
