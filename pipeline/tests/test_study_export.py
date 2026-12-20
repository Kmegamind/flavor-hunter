"""#107 (AC-09-17): the study export for the model study (11) carries random study ids only.

The export is the `flavor-hunter-eval-export/1` document that the web app's offline scorer reads (#99,
apps/web/src/engine/eval/export.ts). These tests check, on plain rows and on a throwaway fh_test_* database with
every migration and a published fixture catalog, that the output never holds a user id, an email, a name or any
text a person typed (skip terms, annotation notes, custom dish names), and that app users get a fresh random id
per export whose mapping is never written anywhere.
"""

import json
import os
import re
import subprocess
import uuid
from pathlib import Path

import psycopg
import pytest
from psycopg import sql

from flavor_pipeline import cli
from flavor_pipeline import study_export as se
from flavor_pipeline.database import REPO_ROOT

STAGING_FIXTURES = Path(__file__).parent / "fixtures" / "staging"

EMAIL = re.compile(r"[^@\s]+@[^@\s]+\.[a-z]{2,}", re.I)
FREE_TEXT_KEYS = {"note", "skip_terms", "term", "name", "native_name", "description", "display_name", "props"}
IDENTITY_KEYS = {"user_id", "email", "id", "meal_log_id", "custom_dish_id", "session_id"}


# ------------------------------------------------------------------------------------------------ plain rows


def _engine() -> dict:
    return {"version": "ec-test-1", "config": {"version": "ec-test-1", "weights": {}}}


def _dish(dish_id: str, **over) -> dict:
    row = {"dish_id": dish_id, "concept_id": dish_id.split("/")[0], "source": "catalog", "batch": None,
           "canonical_name": f"Dish {dish_id}", "variant_label": None, "region": "Testland", "subregion": None,
           "country_code": "XT", "meal_role": "main", "is_gated": False, "is_eligible_after_consensus": True,
           "rating_source": "test", "label_version": "v1", "hidden_ingredient_risks": None,
           "flavour_grammar": {"base": [], "body": [], "accent": []}, "numbing_level": 0, "make_time_min": 30,
           "home_make_difficulty": 1, "eat_out_us": 2, "wd_sitelinks": 4}
    row.update({d: 0.5 for d in se.FLAVOUR_DIMENSIONS})
    row.update(over)
    return row


def _data(**over) -> dict:
    s1, s2 = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
    u1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    data = {
        "engine_config": _engine(),
        "region_priors": [{"region": "Testland", "meal_group": "main", "dimension": "sweet",
                           "prior_mean": 0.4, "prior_sd": 0.1}],
        "places": [{"iso2": "XT", "cuisine_region": "Testland"}],
        "dishes": [_dish("XT-001/ref"), _dish("XT-002/ref")],
        "dietary": [(d, r, "compatible") for d in ("XT-001/ref", "XT-002/ref") for r in se.DIETARY_RULES],
        "participants": [
            {"study_id": s2, "consent_at": "2026-12-19T10:05:00+00:00", "homes": ["XT"],
             "favourites": ["XT-002/ref"], "rules": ["vegan"], "skip_terms": ["coriander", "me@example.com"],
             "heat": "mild", "numbing": None, "onboarding_done_at": "2026-12-19T10:06:00+00:00",
             "completed_at": None, "sample": [{"dish_id": "XT-001/ref", "group": "home"}], "sample_seed": 7},
            {"study_id": s1, "consent_at": "2026-12-19T10:00:00+00:00", "homes": [], "favourites": [],
             "rules": [], "skip_terms": [], "heat": None, "numbing": None, "onboarding_done_at": None,
             "completed_at": None, "sample": None, "sample_seed": None},
        ],
        "ratings": [{"study_id": s2, "dish_id": "XT-001/ref", "eaten": True, "rating": "loved", "would_try": None,
                     "note": "my grandmother made this", "created_at": "2026-12-19T10:07:00+00:00"}],
        "app_users": [{"user_id": u1, "email": "friend@example.com", "display_name": "Friend",
                       "onboarding_completed_at": "2026-12-18T09:00:00+00:00", "homes": ["XT"],
                       "favourites": ["XT-001/ref"], "custom_favourites": ["Auntie's noodles"],
                       "rules": ["halal"], "skip_terms": ["olives"], "heat": 2, "numbing": 0}],
        "app_feedback": [{"user_id": u1, "meal_log_id": str(uuid.uuid4()), "dish_id": "XT-002/ref",
                          "rating": "not_for_me", "reasons": ["too_spicy"], "eaten_at": "2026-12-18T19:00:00+00:00",
                          "answered_at": "2026-12-18T21:00:00+00:00"}],
        "app_signals": [{"user_id": u1, "id": str(uuid.uuid4()), "kind": "too_much", "dish_id": "XT-002/ref",
                         "dimension": "chili_heat", "source": "feedback", "created_at": "2026-12-18T21:00:00+00:00"}],
    }
    data.update(over)
    return data


def _walk(x, path=""):
    """Every (key path, key, value) at any depth of a JSON document."""
    if isinstance(x, dict):
        for k, v in x.items():
            yield f"{path}.{k}", k, v
            yield from _walk(v, f"{path}.{k}")
    elif isinstance(x, list):
        for i, v in enumerate(x):
            yield from _walk(v, f"{path}[{i}]")


def _people_sections(doc: dict) -> dict:
    return {k: doc[k] for k in ("participants", "ratings", "app_users", "app_feedback", "app_signals")}


def _assert_anonymous(doc: dict, user_ids=()) -> None:
    text = json.dumps(doc, ensure_ascii=False)
    for uid in user_ids:
        assert uid not in text, "a real user id reached the export"
    assert not EMAIL.search(json.dumps(_people_sections(doc))), "an email address reached the export"
    for where, key, _ in _walk(_people_sections(doc)):
        assert key not in IDENTITY_KEYS, f"identity column {where}"
        assert key not in FREE_TEXT_KEYS, f"free-text column {where}"
    for p in doc["participants"] + doc["app_users"]:
        uuid.UUID(p["study_id"])  # a random uuid, nothing else


def test_format_matches_the_offline_scorer():
    doc = se.build_study_export(_data())
    assert doc["format"] == "flavor-hunter-eval-export/1" == se.EXPORT_FORMAT
    assert doc["engine_config"] == _engine()
    assert doc["places"] == [{"iso2": "XT", "cuisine_region": "Testland"}]
    d = doc["dishes"][0]
    assert d["dish_id"] == "XT-001/ref" and d["country_code"] == "XT" and d["wd_sitelinks"] == 4
    assert set(d["flavour"]) == set(se.FLAVOUR_DIMENSIONS)
    assert d["dietary"] == {r: "compatible" for r in se.DIETARY_RULES}


def test_no_user_id_email_or_free_text_in_the_output():
    data = _data()
    doc = se.build_study_export(data)
    _assert_anonymous(doc, user_ids=[u["user_id"] for u in data["app_users"]])
    text = json.dumps(doc)
    for typed in ("coriander", "olives", "grandmother", "Auntie", "Friend"):
        assert typed not in text


def test_every_people_row_uses_only_allow_listed_columns():
    doc = se.build_study_export(_data())
    for section, allowed in se.ALLOWED_FIELDS.items():
        for row in doc[section]:
            assert set(row) <= allowed, (section, set(row) - allowed)
    # and the allow-lists themselves hold no identity or free-text column
    for allowed in se.ALLOWED_FIELDS.values():
        assert not allowed & (IDENTITY_KEYS | FREE_TEXT_KEYS)


def test_study_raters_keep_their_random_study_id_and_answers():
    doc = se.build_study_export(_data())
    by_id = {p["study_id"]: p for p in doc["participants"]}
    p = by_id["22222222-2222-4222-8222-222222222222"]
    assert p["homes"] == ["XT"] and p["favourites"] == ["XT-002/ref"] and p["rules"] == ["vegan"]
    assert p["heat"] == "mild" and p["numbing"] is None and p["status"] == "completed"
    assert "skip_terms" not in p
    # consent order: the earlier consent first
    assert doc["participants"][0]["study_id"].startswith("1111")
    r = doc["ratings"][0]
    assert r == {"study_id": p["study_id"], "dish_id": "XT-001/ref", "eaten": True, "rating": "loved",
                 "would_try": None, "group": "home"}


def test_test_sessions_are_marked_and_an_unknown_test_id_stops_the_export():
    doc = se.build_study_export(_data(), test_study_ids={"11111111-1111-4111-8111-111111111111"})
    assert {p["study_id"][:4]: p["status"] for p in doc["participants"]} == {"1111": "test", "2222": "completed"}
    with pytest.raises(se.StudyExportError, match="not a participant"):
        se.build_study_export(_data(), test_study_ids={"33333333-3333-4333-8333-333333333333"})


def test_app_users_get_a_fresh_random_id_each_export_and_keep_it_across_their_rows():
    data = _data()
    a, b = se.build_study_export(data), se.build_study_export(data)
    (ua,), (ub,) = a["app_users"], b["app_users"]
    assert ua["study_id"] != ub["study_id"], "the pseudonym must not be stable across exports"
    assert a["app_feedback"][0]["study_id"] == ua["study_id"] == a["app_signals"][0]["study_id"]
    assert ua["heat"] == "medium" and ua["numbing"] == "no_numbing"
    assert ua["favourites"] == ["XT-001/ref"] and ua["rules"] == ["halal"]
    assert a["app_feedback"][0] == {"study_id": ua["study_id"], "dish_id": "XT-002/ref", "rating": "not_for_me",
                                    "reasons": ["too_spicy"], "eaten_at": "2026-12-18T19:00:00+00:00",
                                    "answered_at": "2026-12-18T21:00:00+00:00"}
    # app pseudonyms never collide with a study rater's id
    assert ua["study_id"] not in {p["study_id"] for p in a["participants"]}


def test_app_rows_for_a_user_without_a_profile_stop_the_export():
    data = _data(app_feedback=[{**_data()["app_feedback"][0], "user_id": str(uuid.uuid4())}])
    with pytest.raises(se.StudyExportError, match="app user"):
        se.build_study_export(data)


def test_the_guard_refuses_a_document_with_an_identity_or_free_text_column():
    doc = se.build_study_export(_data())
    se.check_export(doc)
    for section, key in (("participants", "user_id"), ("ratings", "note"), ("app_users", "email"),
                         ("participants", "skip_terms")):
        bad = json.loads(json.dumps(doc))
        bad[section][0][key] = "x"
        with pytest.raises(se.StudyExportError, match="not allowed"):
            se.check_export(bad)
    bad = json.loads(json.dumps(doc))
    bad["app_feedback"][0]["dish_id"] = "someone@example.com"
    with pytest.raises(se.StudyExportError, match="email"):
        se.check_export(bad)
    leaked = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    bad = json.loads(json.dumps(doc))
    bad["app_signals"][0]["dish_id"] = leaked
    with pytest.raises(se.StudyExportError, match="user id"):
        se.check_export(bad, user_ids={leaked})


def test_an_incomplete_catalog_stops_the_export():
    data = _data(dietary=[(d, r, "compatible") for d in ("XT-001/ref",) for r in se.DIETARY_RULES])
    with pytest.raises(se.StudyExportError, match="missing rules"):
        se.build_study_export(data)
    with pytest.raises(se.StudyExportError, match="engine_config"):
        se.build_study_export(_data(engine_config=None))


def test_output_inside_the_repo_must_be_git_ignored(tmp_path):
    se.check_output_path(REPO_ROOT / "data" / "staging" / "model_eval" / "study-export.json")
    se.check_output_path(tmp_path / "study-export.json")  # outside the repo
    with pytest.raises(se.StudyExportError, match="git-ignored"):
        se.check_output_path(REPO_ROOT / "docs" / "study-export.json")


def test_default_output_is_git_ignored():
    out = se.DEFAULT_OUT
    assert out.is_relative_to(REPO_ROOT)
    r = subprocess.run(["git", "check-ignore", "-q", str(out)], cwd=REPO_ROOT, check=False)
    assert r.returncode == 0


# ------------------------------------------------------------------------------------------------ database


def _admin_url() -> str | None:
    from flavor_pipeline.database import resolve_database_url

    if os.environ.get("FH_TEST_DATABASE_URL"):
        return os.environ["FH_TEST_DATABASE_URL"]
    try:
        return resolve_database_url()
    except LookupError:
        return None


@pytest.fixture(scope="module")
def study_db():
    """Every migration, the fixture catalog published to the app tables, and study + app rows."""
    from flavor_pipeline.database import with_dbname
    from flavor_pipeline.dbt import run_dbt
    from flavor_pipeline.load import load
    from flavor_pipeline.migrate import migrate
    from flavor_pipeline.publish import GATE_SELECT, publish

    admin = _admin_url()
    required = os.environ.get("FH_REQUIRE_DB_TESTS") == "1"
    if not admin:
        if required:
            pytest.fail("FH_REQUIRE_DB_TESTS=1 but no FH_TEST_DATABASE_URL / DATABASE_URL is set")
        pytest.skip("no database configured (set DATABASE_URL or FH_TEST_DATABASE_URL)")
    name = f"fh_test_{uuid.uuid4().hex[:8]}_study"
    try:
        with psycopg.connect(with_dbname(admin, "postgres"), autocommit=True) as c:
            c.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
    except psycopg.OperationalError as e:
        if required:
            raise
        pytest.skip(f"database server not reachable: {e}")
    url = with_dbname(admin, name)
    try:
        migrate(url)
        load(url, STAGING_FIXTURES)
        assert run_dbt(["build", *GATE_SELECT], url) == 0, "dbt build failed on the fixture catalog"
        publish(url, gates_exit_code=0)
        yield url, _seed_people(url)
    finally:
        with psycopg.connect(with_dbname(admin, "postgres"), autocommit=True) as c:
            c.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _seed_people(url: str) -> dict:
    """Two study raters (one withdrawn afterwards) and one app user, with typed text everywhere it can go."""
    with psycopg.connect(url) as c:
        d1, d2, d3 = [r[0] for r in c.execute("select dish_id from public.dishes order by dish_id limit 3")]
        s1, s2, gone = (c.execute("insert into public.study_participants default values returning study_id")
                        .fetchone()[0] for _ in range(3))
        c.execute("""insert into public.study_profiles (study_id, homes, favourites, rules, skip_terms, heat,
                         sample, sample_seed) values (%s, '{XT}', %s, '{vegan}', '{typed-skip-term}', 'mild',
                         %s, 41)""",
                  (s1, [d3], json.dumps([{"dish_id": d1, "group": "known"}, {"dish_id": d2, "group": "random"}])))
        c.execute("insert into public.study_ratings (study_id, dish_id, eaten, rating) values (%s, %s, true, 'fine')",
                  (s1, d1))
        c.execute("""insert into public.study_ratings (study_id, dish_id, eaten, would_try)
                     values (%s, %s, false, 'maybe')""", (s1, d2))
        c.execute("""insert into public.study_annotations (study_id, dish_id, dimension, value, note)
                     values (%s, %s, 'sweet', 4, 'typed-annotation-note')""", (s1, d1))
        c.execute("insert into public.study_ratings (study_id, dish_id, eaten, rating) values (%s, %s, true, 'loved')",
                  (gone, d1))
        c.execute("delete from public.study_participants where study_id = %s", (gone,))  # withdrawn (AC-11-33)

        uid = str(uuid.uuid4())
        c.execute("insert into auth.users (id) values (%s)", (uid,))
        c.execute("insert into public.profiles (user_id, display_name, onboarding_completed_at) "
                  "values (%s, 'typed-display-name', now()) on conflict (user_id) do update "
                  "set display_name = excluded.display_name, onboarding_completed_at = now()", (uid,))
        c.execute("insert into public.user_homes (user_id, place_code, position) values (%s, 'XT', 1)", (uid,))
        cd = c.execute("""insert into public.custom_dishes (user_id, name, flavour_grammar, flavour)
                          values (%s, 'typed-custom-dish', '{"base":[],"body":[],"accent":[]}', '{}')
                          returning id""", (uid,)).fetchone()[0]
        c.execute("insert into public.user_favourites (user_id, position, dish_id) values (%s, 1, %s)", (uid, d2))
        c.execute("insert into public.user_favourites (user_id, position, custom_dish_id) values (%s, 2, %s)",
                  (uid, cd))
        c.execute("insert into public.user_rules (user_id, halal, peanut_free) values (%s, true, true)", (uid,))
        c.execute("insert into public.user_skip_terms (user_id, term) values (%s, 'typed-user-skip')", (uid,))
        c.execute("insert into public.user_heat (user_id, level, numbing) values (%s, 3, 2)", (uid,))
        m1, m2 = (c.execute("insert into public.meal_logs (user_id, dish_id, source) values (%s, %s, 'today') "
                            "returning id", (uid, d)).fetchone()[0] for d in (d1, d2))
        c.execute("insert into public.feedback (user_id, meal_log_id, rating) values (%s, %s, 'loved')", (uid, m1))
        c.execute("insert into public.feedback (user_id, meal_log_id, rating, undone_at) "
                  "values (%s, %s, 'fine', now())", (uid, m2))
        c.execute("insert into public.user_signals (user_id, kind, dish_id, source) values (%s, 'positive', %s, "
                  "'feedback')", (uid, d1))
        c.execute("insert into public.user_signals (user_id, kind, dish_id, source, undone_at) "
                  "values (%s, 'negative', %s, 'card', now())", (uid, d2))
    return {"raters": {str(s1), str(s2)}, "withdrawn": str(gone), "user_id": uid, "dishes": (d1, d2, d3)}


def test_database_export_is_anonymous_and_complete(study_db, tmp_path):
    url, seeded = study_db
    out = tmp_path / "study-export.json"
    summary = se.export_study(url, out)
    doc = json.loads(out.read_text(encoding="utf-8"))
    _assert_anonymous(doc, user_ids=[seeded["user_id"]])
    text = out.read_text(encoding="utf-8")
    for typed in ("typed-skip-term", "typed-annotation-note", "typed-display-name", "typed-custom-dish",
                  "typed-user-skip"):
        assert typed not in text, typed
    assert seeded["withdrawn"] not in text, "a withdrawn rater must be gone from the export"

    assert {p["study_id"] for p in doc["participants"]} == seeded["raters"]
    d1, d2, d3 = seeded["dishes"]
    assert sorted((r["dish_id"], r["group"], r["rating"], r["would_try"]) for r in doc["ratings"]) == [
        (d1, "known", "fine", None), (d2, "random", None, "maybe")]
    rater = next(p for p in doc["participants"] if p["favourites"])
    assert rater["favourites"] == [d3] and rater["rules"] == ["vegan"] and rater["sample_seed"] == 41

    (user,) = doc["app_users"]
    assert user["homes"] == ["XT"] and user["favourites"] == [d2]
    assert user["rules"] == ["halal", "peanut_free"] and user["heat"] == "hot" and user["numbing"] == "bring_the_tingle"
    assert [(f["dish_id"], f["rating"]) for f in doc["app_feedback"]] == [(d1, "loved")]  # undone answer left out
    assert [(s["dish_id"], s["kind"]) for s in doc["app_signals"]] == [(d1, "positive")]  # undone signal left out

    with psycopg.connect(url) as c:
        n_dishes = c.execute("select count(*) from public.dishes").fetchone()[0]
        active = c.execute("select version from public.engine_config where is_active").fetchone()[0]
    assert len(doc["dishes"]) == n_dishes and doc["engine_config"]["version"] == active
    assert summary == {"out": str(out), "participants": 2, "ratings": 2, "app_users": 1, "app_feedback": 1,
                       "app_signals": 1, "dishes": n_dishes, "engine_version": active}


def test_cli_export_study_writes_the_file_and_marks_test_sessions(study_db, tmp_path, capsys):
    url, seeded = study_db
    out = tmp_path / "e.json"
    test_id = sorted(seeded["raters"])[0]
    assert cli.main(["export-study", "--database-url", url, "--out", str(out), "--test-study-id", test_id]) == 0
    doc = json.loads(out.read_text(encoding="utf-8"))
    assert {p["study_id"]: p["status"] for p in doc["participants"]}[test_id] == "test"
    printed = capsys.readouterr().out
    assert "export-study: 2 raters" in printed and url not in printed


def test_cli_export_study_refuses_a_tracked_path_and_writes_nothing(study_db, capsys):
    url, _ = study_db
    out = REPO_ROOT / "docs" / "study-export.json"
    assert cli.main(["export-study", "--database-url", url, "--out", str(out)]) == 1
    assert not out.exists()
    assert "git-ignored" in capsys.readouterr().err
