"""#43 (AC-11-23): data/seed/engine_config.json is the one weighted-dimension list, and its loader.

The file checks mirror apps/web/src/engine/config/weighted-dimensions.ts; the database tests load the seed into
public.engine_config in a throwaway database.
"""

import copy
import csv
import json

import psycopg
import pytest

from flavor_pipeline import engine_config as ec
from flavor_pipeline.database import REPO_ROOT
from flavor_pipeline.migrate import migrate
from flavor_pipeline.staging.catalog import DIMS


@pytest.fixture
def seed() -> dict:
    return ec.read_seed()


def test_seed_is_valid(seed):
    assert ec.validate(seed) == []


def test_every_weighted_dimension_has_a_pass_or_coarse_verdict(seed):
    weighted = [d for d, w in seed["dimensionWeights"].items() if w > 0]
    assert len(weighted) == 15
    for dim in weighted:
        assert seed["verdicts"][dim]["verdict"] in ("pass", "coarse"), dim
        assert seed["verdicts"][dim]["study"] in seed["studies"], dim


def test_serving_temp_and_bitter_stay_off_the_vector(seed):
    for dim in ("serving_temp", "bitter"):
        assert seed["dimensionWeights"].get(dim, 0) == 0
        assert "owner" in seed["offVector"][dim]


def test_verdicts_match_the_recorded_study_results(seed):
    """The verdicts are copied from the #21 results file, not typed in by hand."""
    study = seed["studies"]["llm-self-consistency-2026-12-18"]
    with (REPO_ROOT / study["results"]).open(newline="", encoding="utf-8") as f:
        results = {r["dimension"]: r for r in csv.DictReader(f)}
    assert sorted(seed["verdicts"]) == sorted(DIMS) == sorted(results)
    for dim, v in seed["verdicts"].items():
        r = results[dim]
        assert v["verdict"] == r["verdict"], dim
        assert (v["alpha"], v["ciLow"], v["ciHigh"]) == (float(r["alpha"]), float(r["ci_low"]),
                                                         float(r["ci_high"])), dim


@pytest.mark.parametrize(("alpha", "ci_low", "verdict"), [
    (0.9, 0.7, "pass"), (0.8, 0.667, "pass"), (0.85, 0.6, "coarse"), (0.667, 0.5, "coarse"), (0.66, 0.5, "fail"),
])
def test_verdict_rule(alpha, ci_low, verdict):
    assert ec.verdict_by_rule(alpha, ci_low) == verdict


def _broken(seed: dict, change) -> list[str]:
    data = copy.deepcopy(seed)
    change(data)
    return ec.validate(data)


@pytest.mark.parametrize(("change", "message"), [
    (lambda d: d["verdicts"].pop("umami"), "umami carries weight but has no recorded verdict"),
    (lambda d: d["verdicts"]["umami"].update(verdict="fail", alpha=0.5, ciLow=0.4), "umami carries weight but"),
    (lambda d: d["verdicts"]["umami"].update(alpha=0.7, ciLow=0.6, ciHigh=0.8), "rule gives coarse"),
    (lambda d: d["verdicts"]["salty"].update(verdict="coarse", alpha=0.75, ciLow=0.65),
     "salty is coarse"),
    (lambda d: d["verdicts"]["umami"].update(study="made-up"), "made-up"),
    (lambda d: d["verdicts"].update(crunchiness={}), "unknown dimension crunchiness"),
    (lambda d: d["dimensionWeights"].update(bitter=1), "bitter"),
    (lambda d: d["offVector"].pop("serving_temp"), "serving_temp needs its reason in offVector"),
    (lambda d: d.update(version=""), "version"),
])
def test_validate_rejects_a_list_without_evidence(seed, change, message):
    problems = _broken(seed, change)
    assert any(message in p for p in problems), problems


def test_read_seed_refuses_an_invalid_file(tmp_path, seed):
    seed["verdicts"].pop("sweet")
    p = tmp_path / "engine_config.json"
    p.write_text(json.dumps(seed), encoding="utf-8")
    with pytest.raises(ec.EngineConfigError, match="sweet"):
        ec.read_seed(p)


# ---------------------------------------------------------------- loading into public.engine_config


def _rows(url: str) -> list[tuple]:
    with psycopg.connect(url) as c:
        return c.execute("select version, is_active, config from public.engine_config order by version").fetchall()


def test_load_inserts_the_seed_as_the_active_version_and_is_idempotent(test_db, seed):
    migrate(test_db)
    assert ec.load_engine_config(test_db) == seed["version"]
    assert ec.load_engine_config(test_db) == seed["version"]  # a re-run changes nothing
    rows = _rows(test_db)
    assert [(v, a) for v, a, _ in rows] == [(seed["version"], True)]
    assert rows[0][2] == seed  # the whole file, evidence included


def test_a_new_version_becomes_the_only_active_one(test_db, seed, tmp_path):
    migrate(test_db)
    ec.load_engine_config(test_db)
    newer = copy.deepcopy(seed)
    newer["version"] = "test-newer"
    p = tmp_path / "engine_config.json"
    p.write_text(json.dumps(newer), encoding="utf-8")
    ec.load_engine_config(test_db, p)
    assert [(v, a) for v, a, _ in _rows(test_db)] == [(seed["version"], False), ("test-newer", True)]


def test_a_changed_list_under_an_existing_version_is_refused(test_db, seed, tmp_path):
    """A version names one list for good: picks store it as engine_version (AC-11-23)."""
    migrate(test_db)
    ec.load_engine_config(test_db)
    changed = copy.deepcopy(seed)
    changed["dimensionWeights"]["sweet"] = 2
    p = tmp_path / "engine_config.json"
    p.write_text(json.dumps(changed), encoding="utf-8")
    with pytest.raises(ec.EngineConfigError, match="new version"):
        ec.load_engine_config(test_db, p)
    assert _rows(test_db)[0][2] == seed  # rolled back, previous row unchanged
