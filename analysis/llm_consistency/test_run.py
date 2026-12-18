"""Tests for the prompt, response parsing and the resumable runner (no network).

Run: uv run --project analysis pytest analysis/llm_consistency -q
"""

import json

import pytest
from prompt import DIMS, build_messages, parse_values, prompt_hash
from run import (
    ApiError,
    completed_keys,
    cost_usd,
    load_api_key,
    post_with_backoff,
    run_study,
)

DISH = {
    "dish_id": "EA-JP-044/ref",
    "canonical_name": "Daifuku",
    "variant_label": "anko",
    "region": "Japan",
    "subregion": "National",
    "meal_role": "dessert",
    "sweet": "0.7",  # catalog value: must never reach the prompt
}
GOOD = {d: 0.25 for d in DIMS}


# --- prompt ------------------------------------------------------------------------------


def test_prompt_names_the_dish_but_never_shows_current_values():
    msgs = build_messages(DISH, "production")
    text = " ".join(m["content"] for m in msgs)
    assert "Daifuku" in text and "anko" in text and "Japan" in text and "dessert" in text
    assert "0.7" not in msgs[-1]["content"]
    assert "json" in text.lower()  # DeepSeek JSON mode requires the word in the prompt
    for d in DIMS:
        assert d in text


def test_paraphrase_prompt_differs_but_keeps_all_dimension_keys():
    prod = build_messages(DISH, "production")
    para = build_messages(DISH, "paraphrase")
    assert prod[0]["content"] != para[0]["content"]
    for d in DIMS:
        assert d in para[0]["content"]
    assert prompt_hash("production") != prompt_hash("paraphrase")
    assert prompt_hash("production") == prompt_hash("production")
    assert len(prompt_hash("production")) == 64


def test_parse_values_accepts_numbers_and_null():
    payload = dict(GOOD, bitter=None)
    got = parse_values(json.dumps(payload))
    assert got["sweet"] == 0.25 and got["bitter"] is None


@pytest.mark.parametrize(
    "bad",
    [
        "",
        "not json",
        json.dumps({d: 0.2 for d in DIMS[:-1]}),  # a dimension missing
        json.dumps(dict(GOOD, sweet=1.3)),  # out of range
        json.dumps(dict(GOOD, sweet="high")),  # not a number
        json.dumps(dict(GOOD, sweet=True)),  # bool is not a number here
    ],
)
def test_parse_values_rejects_invalid_output(bad):
    with pytest.raises(ValueError):
        parse_values(bad)


# --- API key handling --------------------------------------------------------------------


def test_load_api_key_reads_only_the_named_variable(tmp_path, monkeypatch):
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)  # never compare against (or print) a real key
    env = tmp_path / ".env"
    env.write_text('OTHER=x\n# comment\nexport DEEPSEEK_API_KEY="sk-test-123"\n')
    assert load_api_key(env) == "sk-test-123", "key from the env file was not returned"


def test_load_api_key_missing_does_not_echo_file_contents(tmp_path, monkeypatch):
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    env = tmp_path / ".env"
    env.write_text("OTHER=secret-value\n")
    with pytest.raises(RuntimeError) as err:
        load_api_key(env)
    assert "secret-value" not in str(err.value)


# --- backoff -----------------------------------------------------------------------------


def test_backoff_retries_rate_limit_then_succeeds():
    calls, sleeps = [], []

    def send(payload):
        calls.append(payload)
        if len(calls) < 3:
            raise ApiError(429, "rate limit")
        return {"ok": True}

    assert post_with_backoff(send, {"x": 1}, sleep=sleeps.append) == {"ok": True}
    assert len(calls) == 3
    assert len(sleeps) == 2 and sleeps[1] > sleeps[0]


def test_backoff_does_not_retry_auth_or_balance_errors():
    calls = []

    def send(payload):
        calls.append(payload)
        raise ApiError(402, "insufficient balance")

    with pytest.raises(ApiError):
        post_with_backoff(send, {}, sleep=lambda s: None)
    assert len(calls) == 1


# --- cost --------------------------------------------------------------------------------


def test_cost_uses_cache_hit_miss_and_output_prices():
    usage = {"prompt_cache_hit_tokens": 10**6, "prompt_cache_miss_tokens": 10**6, "completion_tokens": 10**6}
    prices = {"input_cache_hit": 0.01, "input_cache_miss": 0.30, "output": 1.20}
    assert cost_usd(usage, prices) == pytest.approx(1.51)


# --- resumable runner --------------------------------------------------------------------


def _fake_response(content):
    return {
        "model": "fake-model",
        "system_fingerprint": "fp_test",
        "choices": [{"message": {"content": content}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": 10, "completion_tokens": 5, "prompt_cache_hit_tokens": 0,
                  "prompt_cache_miss_tokens": 10},
    }


def _dishes(n):
    return [dict(DISH, dish_id=f"d{i}", canonical_name=f"Dish {i}") for i in range(n)]


def test_runner_writes_one_record_per_dish_with_provenance(tmp_path):
    out = tmp_path / "raw.jsonl"
    seen = []

    def call(payload):
        seen.append(payload)
        return _fake_response(json.dumps(GOOD))

    summary = run_study(_dishes(4), run_id="run1", variant="production", out_path=out, call=call, seed=1)
    lines = [json.loads(x) for x in out.read_text().splitlines()]
    assert summary["done"] == 4 and len(lines) == 4
    rec = lines[0]
    for key in ["run", "variant", "dish_id", "ok", "values", "model_requested", "model_returned",
                "system_fingerprint", "prompt_hash", "params", "usage", "timestamp"]:
        assert key in rec
    assert rec["prompt_hash"] == prompt_hash("production")
    assert rec["params"]["response_format"] == {"type": "json_object"}
    assert "api_key" not in json.dumps(rec).lower()
    assert len(seen[0]["messages"]) == 2  # fresh context: system + one dish, no history


def test_runner_resumes_without_rebilling_finished_dishes(tmp_path):
    out = tmp_path / "raw.jsonl"
    calls = []

    def flaky(payload):
        calls.append(payload)
        if len(calls) == 3:
            raise ApiError(400, "bad request")  # not retried: recorded as a failure
        return _fake_response(json.dumps(GOOD))

    run_study(_dishes(4), run_id="run1", variant="production", out_path=out, call=flaky, seed=1)
    assert len(completed_keys(out)) == 3

    calls.clear()
    run_study(_dishes(4), run_id="run1", variant="production", out_path=out, call=flaky, seed=1)
    assert len(calls) == 1  # only the failed dish is sent again
    assert len(completed_keys(out)) == 4


def test_runner_shuffles_dish_order_per_run(tmp_path):
    orders = {}
    for run_id in ["run1", "run2"]:
        names = []

        def call(payload, names=names):
            names.append(payload["messages"][-1]["content"])
            return _fake_response(json.dumps(GOOD))

        run_study(_dishes(12), run_id=run_id, variant="production", out_path=tmp_path / f"{run_id}.jsonl",
                  call=call, seed=1)
        orders[run_id] = names
    assert orders["run1"] != orders["run2"]
    assert sorted(orders["run1"]) == sorted(orders["run2"])


def test_runner_retries_unparseable_output_and_counts_its_usage(tmp_path):
    out = tmp_path / "raw.jsonl"
    replies = iter(["   ", json.dumps(GOOD)])  # DeepSeek JSON mode can return blank content

    def call(payload):
        return _fake_response(next(replies))

    run_study(_dishes(1), run_id="run1", variant="production", out_path=out, call=call, seed=1)
    rec = json.loads(out.read_text().splitlines()[-1])
    assert rec["ok"] is True and rec["attempts"] == 2
    assert rec["usage"]["completion_tokens"] == 10  # both attempts were billed
