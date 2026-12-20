"""#96: LLM labelling of shellfish, egg and soy behind a human spot-check gate (AC-11-15 [safety]).

The LLM is always mocked: these tests never call DeepSeek. Each part of the gate has a test that fails when that
check is removed: a missing sheet, an unmarked row, fewer than 100 rows, a sheet that does not match the labels,
a row that is not a main, and one false `compatible` each keep the rule's `compatible` labels out of the load.
"""

import csv
import json
import math

import pytest

from flavor_pipeline import lexicon as lx
from flavor_pipeline.label import dietary as lb

LEX = lx.load_lexicon()


def dish(i, *, region="Testland", meal_role="main", ingredients=(("rice", False),), risks=""):
    grammar = {"base": [{"ingredient": n, **({"optional": True} if o else {})} for n, o in ingredients]}
    return lb.DishIn(dish_id=f"D-{i}/ref", canonical_name=f"Dish {i}", place="Testland", region=region,
                     meal_role=meal_role, flavour_grammar=grammar, hidden_ingredient_risks=risks)


def fake_model(answers_by_call):
    """Each call returns the next answer list; the messages are kept for inspection."""
    calls = []

    def complete(messages):
        calls.append(messages)
        answers = answers_by_call[len(calls) - 1] if len(calls) <= len(answers_by_call) else []
        if isinstance(answers, Exception):
            raise answers
        return {"dishes": answers}
    return complete, calls


def _step(steps, name):
    return {s.step: s for s in steps}[name]


# ---------------------------------------------------------------- prompt
def test_prompt_uses_the_grammar_and_hidden_risks_and_no_ids():
    d = dish(1, ingredients=(("noodles", False), ("fried shallot", True)), risks="broth may use shrimp heads")
    msgs = lb.build_messages("shellfish_free", [d])
    text = msgs[1]["content"]
    assert "noodles" in text and "fried shallot" in text and '"optional": true' in text
    assert "broth may use shrimp heads" in text
    assert "Dish 1" in text and "Testland" in text
    assert "D-1/ref" not in text  # catalog ids stay out of the prompt; the reply uses the batch position
    assert "shellfish" in msgs[0]["content"].lower() and "unknown" in msgs[0]["content"]


@pytest.mark.parametrize("rule", lb.RULES)
def test_every_rule_has_its_own_definition(rule):
    system = lb.build_messages(rule, [dish(1)])[0]["content"]
    assert lb.RULE_DEFINITIONS[rule] in system


def test_unknown_rule_is_refused():
    with pytest.raises(ValueError):
        lb.build_messages("fish_free", [dish(1)])


# ---------------------------------------------------------------- drafting
def test_draft_stores_rating_source_and_label_version_per_row():
    complete, calls = fake_model([[{"id": 1, "status": "compatible", "reason": "rice and herbs"}]])
    rows, steps = lb.draft({"egg_free": [dish(1)]}, complete, LEX)
    assert len(calls) == 1
    assert rows == [{"dish_id": "D-1/ref", "rule": "egg_free", "status": "compatible", "reason": "rice and herbs",
                     "meal_role": "main", "region": "Testland", "source": "llm_draft",
                     "label_version": lb.LABEL_VERSION, "model": lb.MODEL, "prompt_version": lb.PROMPT_VERSION}]
    assert _step(steps, "dietary_llm_labels_egg_free").rows_out == 1


def test_draft_never_keeps_compatible_when_the_lexicon_matches_anything_for_the_rule():
    """Safety guard independent of the spot check: an optional or may-contain hit, or a risk-note hit, turns an
    LLM `compatible` into `unknown`."""
    dishes = [
        dish(1, ingredients=(("rice", False), ("dried shrimp", True))),   # optional shellfish
        dish(2, risks="the paste may contain shrimp"),                     # risk note
        dish(3),                                                           # clean
        dish(4, ingredients=(("shrimp paste", False),)),                  # required hit: LLM says not_compatible
    ]
    complete, _ = fake_model([[{"id": i, "status": s} for i, s in
                               ((1, "compatible"), (2, "compatible"), (3, "compatible"), (4, "not_compatible"))]])
    rows, steps = lb.draft({"shellfish_free": dishes}, complete, LEX)
    status = {r["dish_id"]: r["status"] for r in rows}
    assert status == {"D-1/ref": "unknown", "D-2/ref": "unknown", "D-3/ref": "compatible",
                      "D-4/ref": "not_compatible"}
    assert _step(steps, "dietary_llm_labels_shellfish_free").notes["compatible_blocked_by_lexicon"] == 2


def test_draft_drops_bad_answers_and_failed_batches():
    dishes = [dish(i) for i in range(1, 6)]
    complete, calls = fake_model([
        [{"id": 1, "status": "compatible"}, {"id": 2, "status": "maybe"}, {"id": 9, "status": "compatible"},
         "junk", {"id": 1, "status": "not_compatible"}],
        RuntimeError("timeout"),
    ])
    rows, steps = lb.draft({"soy_free": dishes}, complete, LEX, batch_size=3)
    assert len(calls) == 2
    # a repeated id keeps the most cautious answer
    assert [(r["dish_id"], r["status"]) for r in rows] == [("D-1/ref", "not_compatible")]
    assert _step(steps, "dietary_llm_labels_soy_free").dropped == {
        "batch_failed": 2, "invalid_status": 1, "not_an_object": 1, "unknown_id": 1}


# ---------------------------------------------------------------- spot-check sheet
def _labels(rule, n_by_region, status="compatible", meal_role="main"):
    tag = "" if (status, meal_role) == ("compatible", "main") else f"{status}-{meal_role}-"
    return [{"dish_id": f"{tag}{region}-{i}", "rule": rule, "status": status, "reason": "", "meal_role": meal_role,
             "region": region, "source": "llm_draft", "label_version": lb.LABEL_VERSION, "model": lb.MODEL,
             "prompt_version": lb.PROMPT_VERSION}
            for region, n in n_by_region.items() for i in range(n)]


def _info(labels):
    return {r["dish_id"]: dish(0, region=r["region"]) for r in labels}


def test_sheet_samples_compatible_mains_only_stratified_and_seeded():
    labels = (_labels("egg_free", {"A": 150, "B": 40, "C": 2})
              + _labels("egg_free", {"N": 50}, status="not_compatible")
              + _labels("egg_free", {"S": 50}, meal_role="snack")
              + _labels("soy_free", {"Z": 50}))
    info = _info(labels)
    s1 = lb.spot_check_rows("egg_free", labels, info)
    s2 = lb.spot_check_rows("egg_free", labels, info)
    assert s1 == s2 and len(s1) == lb.SAMPLE_SIZE == 100
    regions = [r["region"] for r in s1]
    assert set(regions) == {"A", "B", "C"}  # only compatible egg_free mains, every region present
    assert regions.count("A") > regions.count("B") > regions.count("C") >= 1
    assert list(s1[0]) == lb.SHEET_COLUMNS and all(r["verdict"] == "" for r in s1)
    assert lb.spot_check_rows("egg_free", labels, info, seed=lb.SEED + 1) != s1


# ---------------------------------------------------------------- gate
def _write(d, labels, sheets):
    d.mkdir(parents=True, exist_ok=True)
    (d / lb.LABELS_FILE).write_text(json.dumps(labels), encoding="utf-8")
    for rule, sheet in sheets.items():
        with (d / lb.sheet_file(rule)).open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=lb.SHEET_COLUMNS)
            w.writeheader()
            w.writerows(sheet)


def _marked(rule, labels, verdict="ok"):
    sheet = lb.spot_check_rows(rule, labels, _info(labels))
    for r in sheet:
        r["verdict"] = verdict
    return sheet


def _loaded(rows, rule, status):
    return sum(1 for r in rows if r["rule"] == rule and r["status"] == status)


@pytest.fixture
def labels():
    return (_labels("shellfish_free", {"A": 90, "B": 30})
            + _labels("shellfish_free", {"A": 5}, status="not_compatible")
            + _labels("shellfish_free", {"A": 7}, status="unknown"))


def test_gate_approves_a_complete_clean_sheet_of_100(tmp_path, labels):
    _write(tmp_path, labels, {"shellfish_free": _marked("shellfish_free", labels)})
    rows, steps = lb.gate(tmp_path)
    step = {s.step: s for s in steps}["dietary_llm_gate_shellfish_free"]
    assert step.notes["status"] == "approved"
    assert _loaded(rows, "shellfish_free", "compatible") == 120
    assert _loaded(rows, "shellfish_free", "not_compatible") == 5
    assert _loaded(rows, "shellfish_free", "unknown") == 0  # unknown is the default: never loaded as a row
    assert list(rows[0]) == lb.LOAD_COLUMNS and {r["source"] for r in rows} == {"llm_draft"}
    sc = step.notes["spot_check"]
    assert sc["checked"] == 100 and sc["false_compatible"] == 0
    assert sc["upper_bound_95"] == pytest.approx(1 - 0.05 ** (1 / 100), abs=1e-4)


def _break(sheet, how):
    if how == "missing":
        return None
    if how == "unmarked":
        sheet[3]["verdict"] = ""
    elif how == "bad_verdict":
        sheet[3]["verdict"] = "probably"
    elif how == "too_small":
        del sheet[99]
    elif how == "false_compatible":
        sheet[50]["verdict"] = "wrong"
    elif how == "not_in_labels":
        sheet[0]["dish_id"] = "elsewhere"
    elif how == "duplicate_row":
        sheet[1] = dict(sheet[0])
    elif how == "other_rule":
        sheet[0]["rule"] = "egg_free"
    return sheet


@pytest.mark.parametrize(("how", "status"), [
    ("missing", "spot_check_missing"),
    ("unmarked", "spot_check_incomplete"),
    ("bad_verdict", "spot_check_incomplete"),
    ("too_small", "spot_check_too_small"),
    ("not_in_labels", "spot_check_does_not_match_labels"),
    ("duplicate_row", "spot_check_does_not_match_labels"),
    ("other_rule", "spot_check_does_not_match_labels"),
    ("false_compatible", "spot_check_failed"),
])
def test_gate_keeps_compatible_out_unless_the_spot_check_is_clean(tmp_path, labels, how, status):
    sheet = _break(_marked("shellfish_free", labels), how)
    _write(tmp_path, labels, {"shellfish_free": sheet} if sheet is not None else {})
    rows, steps = lb.gate(tmp_path)
    step = {s.step: s for s in steps}["dietary_llm_gate_shellfish_free"]
    assert step.notes["status"] == status
    assert _loaded(rows, "shellfish_free", "compatible") == 0  # they stay `unknown`
    assert _loaded(rows, "shellfish_free", "not_compatible") == 5  # hiding labels never need the gate


def test_gate_requires_the_sampled_rows_to_be_mains(tmp_path):
    labels = _labels("egg_free", {"A": 120}) + _labels("egg_free", {"S": 10}, meal_role="snack")
    sheet = _marked("egg_free", labels)
    snack = next(r for r in labels if r["meal_role"] == "snack")
    sheet[0].update(dish_id=snack["dish_id"], region=snack["region"])
    _write(tmp_path, labels, {"egg_free": sheet})
    rows, steps = lb.gate(tmp_path)
    assert {s.step: s for s in steps}["dietary_llm_gate_egg_free"].notes["status"] == \
        "spot_check_does_not_match_labels"
    assert _loaded(rows, "egg_free", "compatible") == 0


def test_gate_requires_the_sampled_rows_to_be_compatible_labels(tmp_path, labels):
    sheet = _marked("shellfish_free", labels)
    nc = next(r for r in labels if r["status"] == "not_compatible")
    sheet[0].update(dish_id=nc["dish_id"], region=nc["region"])
    _write(tmp_path, labels, {"shellfish_free": sheet})
    rows, _ = lb.gate(tmp_path)
    assert _loaded(rows, "shellfish_free", "compatible") == 0


def test_gate_decides_each_rule_on_its_own_sheet(tmp_path):
    labels = _labels("shellfish_free", {"A": 110}) + _labels("egg_free", {"A": 110}) + _labels("soy_free", {"A": 3})
    _write(tmp_path, labels, {"shellfish_free": _marked("shellfish_free", labels),
                              "egg_free": _break(_marked("egg_free", labels), "false_compatible")})
    rows, steps = lb.gate(tmp_path)
    status = {s.step: s.notes["status"] for s in steps}
    assert status == {"dietary_llm_gate_shellfish_free": "approved",
                      "dietary_llm_gate_egg_free": "spot_check_failed",
                      "dietary_llm_gate_soy_free": "spot_check_missing"}
    assert (_loaded(rows, "shellfish_free", "compatible"), _loaded(rows, "egg_free", "compatible"),
            _loaded(rows, "soy_free", "compatible")) == (110, 0, 0)


def test_gate_without_labels_loads_nothing(tmp_path):
    rows, steps = lb.gate(tmp_path / "missing")
    assert rows == [] and [s.notes["status"] for s in steps] == ["no_labels"] * 3


def test_gate_refuses_rows_that_are_not_llm_drafts_for_the_three_rules(tmp_path, labels):
    bad = [dict(labels[0], rule="fish_free"), dict(labels[1], source="label"), dict(labels[2], status="maybe")]
    _write(tmp_path, bad + labels[3:], {"shellfish_free": _marked("shellfish_free", labels[3:])})
    rows, _ = lb.gate(tmp_path)
    assert all(r["rule"] in lb.RULES and r["source"] == "llm_draft" and
               r["status"] in ("compatible", "not_compatible") for r in rows)


# ---------------------------------------------------------------- the ~3 % statement
@pytest.mark.parametrize("n", [30, 100, 300])
def test_upper_bound_is_computed_not_hard_coded(n):
    # one-sided 95 % Clopper-Pearson upper bound for 0 events in n trials: 1 - 0.05 ** (1 / n)
    assert lb.upper_bound_95(n) == pytest.approx(1 - math.exp(math.log(0.05) / n))
    assert abs(lb.upper_bound_95(n) - 3 / n) < 0.2 * 3 / n  # the rule of three, roughly


def test_report_states_the_bound_not_zero(tmp_path, labels):
    _write(tmp_path, labels, {"shellfish_free": _marked("shellfish_free", labels)})
    _, steps = lb.gate(tmp_path)
    text = {s.step: s for s in steps}["dietary_llm_gate_shellfish_free"].notes["spot_check"]["statement"]
    assert "0 of 100" in text and "3.0 %" in text and "95 %" in text and "not zero" in text
    # before a spot check the report says what a clean one would mean
    _, steps = lb.gate(tmp_path / "missing")
    assert "3.0 %" in steps[0].notes["requirement"]


# ---------------------------------------------------------------- command line
def test_draft_refuses_without_the_owner_flag(tmp_path, monkeypatch):
    monkeypatch.setattr(lb, "deepseek", lambda *a, **k: pytest.fail("must not build an LLM client"))
    with pytest.raises(SystemExit, match="owner"):
        lb.main(["draft", "--external-dir", str(tmp_path)])
    assert not (tmp_path / lb.LABEL_DIR).exists()


def test_draft_is_one_time(tmp_path, monkeypatch):
    _write(tmp_path / lb.LABEL_DIR, [], {})
    monkeypatch.setattr(lb, "deepseek", lambda *a, **k: pytest.fail("must not build an LLM client"))
    with pytest.raises(SystemExit, match="already exist"):
        lb.main(["draft", "--owner-approved", "--external-dir", str(tmp_path)])


def test_draft_writes_labels_and_one_sheet_per_rule_with_a_mocked_llm(tmp_path, monkeypatch, capsys):
    dishes = {rule: [dish(i) for i in range(1, 4)] for rule in lb.RULES}
    monkeypatch.setenv(lb.API_KEY_VAR, "test-key-not-real")
    monkeypatch.setattr(lb, "candidates_from_db", lambda url: dishes)
    complete, calls = fake_model([[{"id": i, "status": "compatible"} for i in (1, 2, 3)]] * 3)
    monkeypatch.setattr(lb, "deepseek", lambda key: complete)
    assert lb.main(["draft", "--owner-approved", "--external-dir", str(tmp_path),
                    "--database-url", "postgresql://unused"]) == 0
    d = tmp_path / lb.LABEL_DIR
    assert len(json.loads((d / lb.LABELS_FILE).read_text(encoding="utf-8"))) == 9
    for rule in lb.RULES:
        with (d / lb.sheet_file(rule)).open(newline="", encoding="utf-8") as f:
            assert len(list(csv.DictReader(f))) == 3
    assert len(calls) == 3
    assert "test-key-not-real" not in capsys.readouterr().out


def test_status_prints_the_gate_per_rule(tmp_path, capsys):
    assert lb.main(["status", "--external-dir", str(tmp_path)]) == 0
    out = json.loads(capsys.readouterr().out)
    assert [r["status"] for r in out] == ["no_labels"] * 3


# ---------------------------------------------------------------- pipeline wiring
def test_run_stages_only_gated_labels_and_reports_each_rule(repo):
    from flavor_pipeline.config import load_config
    from flavor_pipeline.run import OUT, run

    cfg = load_config(env={}, config_file=repo / "pipeline" / "config.toml")
    labels = (_labels("egg_free", {"A": 110}) + _labels("soy_free", {"A": 110})
              + _labels("soy_free", {"A": 2}, status="not_compatible"))
    _write(cfg.external_dir / lb.LABEL_DIR, labels, {"egg_free": _marked("egg_free", labels),
                                                       "soy_free": _break(_marked("soy_free", labels), "unmarked")})
    rep = run(cfg, skip_fetch=True)
    with (cfg.staging_dir / OUT["dietary_llm_labels"]).open(newline="", encoding="utf-8") as f:
        r = csv.DictReader(f)
        assert r.fieldnames == lb.LOAD_COLUMNS
        staged = list(r)
    assert (_loaded(staged, "egg_free", "compatible"), _loaded(staged, "soy_free", "compatible"),
            _loaded(staged, "soy_free", "not_compatible")) == (110, 0, 2)
    steps = {s.step: s for s in rep.steps if s.source == "llm_draft"}
    assert steps["dietary_llm_gate_egg_free"].notes["status"] == "approved"
    assert steps["dietary_llm_gate_soy_free"].notes["status"] == "spot_check_incomplete"
    assert steps["dietary_llm_gate_shellfish_free"].notes["status"] == "spot_check_missing"
    assert "3.0 %" in (cfg.staging_dir / "dq_report.md").read_text(encoding="utf-8")


def test_load_copies_the_gated_labels_into_their_raw_table():
    from flavor_pipeline import load as ld
    from flavor_pipeline.run import OUT

    t = {t.table: t for t in ld.TABLES}["dietary_llm_labels"]
    assert t.csv == OUT["dietary_llm_labels"] and list(t.columns) == lb.LOAD_COLUMNS
