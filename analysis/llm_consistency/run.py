"""Resumable runner for the LLM self-consistency study (issue #21).

Sends one dish per request (fresh context: system prompt + one user message) to the DeepSeek
chat-completions API (OpenAI-compatible) and appends one JSON line per dish to
data/llm_consistency/raw/<run>.jsonl (git-ignored). Every line records the requested and returned model
id, system fingerprint, prompt hash, all sampling parameters, token usage and the parsed values.

Resumable: dishes that already have an ok record in a run's file are skipped, so a crash or a rerun
never re-bills finished calls. Failed dishes are retried on the next invocation.

The API key is read from an env file (default: the main checkout's git-ignored .env) or from the
DEEPSEEK_API_KEY environment variable. It is never printed, logged or written to any output.

Run from the repo root (5-dish pilot, then the study):
    uv run --project analysis python analysis/llm_consistency/run.py --pilot 5
    uv run --project analysis python analysis/llm_consistency/run.py --runs run1 run2 run3 paraphrase
Standard library only (urllib); no SDK dependency.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import random
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path

from prompt import build_messages, parse_values, prompt_hash

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
SAMPLE = REPO / "analysis" / "dim_audit" / "outputs" / "planned_llm_consistency_sample_100.csv"
OUT_DIR = REPO / "data" / "llm_consistency" / "raw"

# --- Pinned configuration (checked against api-docs.deepseek.com on 2026-12-18) -------------
BASE_URL = "https://api.deepseek.com"
MODEL = "deepseek-flash"  # served by DeepSeek-V4.1-Flash-1214 on 2026-12-18; returned id is recorded per call
PARAMS = {
    "temperature": 1.0,  # API default and DeepSeek's documented setting for data cleaning / analysis
    "max_tokens": 800,
    "response_format": {"type": "json_object"},
    "thinking": {"type": "disabled"},  # non-thinking mode (temperature has no effect in thinking mode)
    "stream": False,
}
# USD per 1M tokens, deepseek-flash, PEAK rates (off-peak is half): an upper bound for cost.
PRICES_PEAK = {"input_cache_hit": 0.006, "input_cache_miss": 0.30, "output": 1.20}

RETRY_STATUS = {429, 500, 502, 503, 504}
MAX_PARSE_ATTEMPTS = 3


class ApiError(Exception):
    def __init__(self, status: int | None, message: str):
        super().__init__(f"HTTP {status}: {message}")
        self.status = status


def load_api_key(env_file: Path | None, name: str = "DEEPSEEK_API_KEY") -> str:
    """Return the key from the environment or from `name=` in env_file. Never echoes file contents."""
    if os.environ.get(name):
        return os.environ[name]
    if env_file is not None and Path(env_file).exists():
        for line in Path(env_file).read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line.startswith("export "):
                line = line[len("export ") :].strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            if key.strip() == name:
                value = value.strip().strip('"').strip("'")
                if value:
                    return value
    raise RuntimeError(f"{name} not found in the environment or in the given env file")


def post_with_backoff(
    send: Callable[[dict], dict],
    payload: dict,
    max_attempts: int = 6,
    base_delay: float = 2.0,
    sleep: Callable[[float], None] = time.sleep,
) -> dict:
    """Retry rate limits (429), server errors and network failures with exponential backoff."""
    for attempt in range(max_attempts):
        try:
            return send(payload)
        except ApiError as err:
            if err.status is not None and err.status not in RETRY_STATUS:
                raise
            if attempt == max_attempts - 1:
                raise
            sleep(base_delay * 2**attempt + random.uniform(0, 1))  # noqa: S311 (jitter, not crypto)
    raise AssertionError("unreachable")


def make_sender(api_key: str, base_url: str = BASE_URL, timeout: float = 120.0) -> Callable[[dict], dict]:
    url = base_url.rstrip("/") + "/chat/completions"

    def send(payload: dict) -> dict:
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {api_key}"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                body = resp.read().decode("utf-8").strip()
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace")[:300]
            raise ApiError(exc.code, detail) from None
        except (urllib.error.URLError, TimeoutError, ConnectionError) as exc:
            raise ApiError(None, type(exc).__name__) from None
        if not body:
            raise ApiError(None, "empty response body")
        return json.loads(body)

    return send


def cost_usd(usage: dict, prices: dict = PRICES_PEAK) -> float:
    hit = usage.get("prompt_cache_hit_tokens", 0)
    miss = usage.get("prompt_cache_miss_tokens", usage.get("prompt_tokens", 0) - hit)
    out = usage.get("completion_tokens", 0)
    return (hit * prices["input_cache_hit"] + miss * prices["input_cache_miss"] + out * prices["output"]) / 1e6


def completed_keys(out_path: Path) -> set[tuple[str, str]]:
    done = set()
    if Path(out_path).exists():
        for line in Path(out_path).read_text(encoding="utf-8").splitlines():
            if line.strip():
                rec = json.loads(line)
                if rec.get("ok"):
                    done.add((rec["run"], rec["dish_id"]))
    return done


def _add_usage(total: dict, usage: dict) -> None:
    for k in ("prompt_tokens", "completion_tokens", "total_tokens", "prompt_cache_hit_tokens",
              "prompt_cache_miss_tokens"):
        total[k] = total.get(k, 0) + int(usage.get(k, 0) or 0)


def label_one(dish: dict, run_id: str, variant: str, call: Callable[[dict], dict], model: str) -> dict:
    payload = {"model": model, "messages": build_messages(dish, variant), **PARAMS}
    usage: dict = {}
    rec = {
        "run": run_id,
        "variant": variant,
        "dish_id": dish["dish_id"],
        "ok": False,
        "values": None,
        "model_requested": model,
        "model_returned": None,
        "system_fingerprint": None,
        "prompt_hash": prompt_hash(variant),
        "params": PARAMS,
        "usage": usage,
        "attempts": 0,
        "finish_reason": None,
        "raw_content": None,
        "error": None,
        "timestamp": None,
    }
    for _ in range(MAX_PARSE_ATTEMPTS):
        rec["attempts"] += 1
        try:
            resp = post_with_backoff(call, payload)
        except ApiError as err:
            rec["error"] = str(err)
            break
        _add_usage(usage, resp.get("usage") or {})
        choice = (resp.get("choices") or [{}])[0]
        content = (choice.get("message") or {}).get("content") or ""
        rec.update(
            model_returned=resp.get("model"),
            system_fingerprint=resp.get("system_fingerprint"),
            finish_reason=choice.get("finish_reason"),
            raw_content=content,
        )
        try:
            rec["values"] = parse_values(content)
            rec["ok"] = True
            rec["error"] = None
            break
        except ValueError as err:
            rec["error"] = f"parse: {err}"
    rec["timestamp"] = datetime.now(UTC).isoformat()
    return rec


def run_study(
    dishes: list[dict],
    run_id: str,
    variant: str,
    out_path: Path,
    call: Callable[[dict], dict],
    seed: int = 20261218,
    model: str = MODEL,
    concurrency: int = 1,
) -> dict:
    """Label every dish once for `run_id`, in a run-specific shuffled order, appending to out_path."""
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    order = list(dishes)
    random.Random(f"{seed}-{run_id}").shuffle(order)  # noqa: S311 (reproducible order, not crypto)
    done = completed_keys(out_path)
    todo = [d for d in order if (run_id, d["dish_id"]) not in done]
    lock = threading.Lock()
    summary = {"run": run_id, "skipped": len(order) - len(todo), "done": 0, "failed": 0, "usage": {}}

    def work(dish: dict) -> None:
        rec = label_one(dish, run_id, variant, call, model)
        with lock:
            with out_path.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
            summary["done" if rec["ok"] else "failed"] += 1
            _add_usage(summary["usage"], rec["usage"])

    if concurrency <= 1:
        for dish in todo:
            work(dish)
    else:
        with ThreadPoolExecutor(max_workers=concurrency) as pool:
            list(pool.map(work, todo))
    summary["cost_usd_peak"] = round(cost_usd(summary["usage"]), 6)
    return summary


def load_sample(path: Path = SAMPLE) -> list[dict]:
    with Path(path).open(encoding="utf-8") as fh:
        return list(csv.DictReader(fh))


def _default_env_file() -> Path:
    # The main checkout's .env (this file may run from a worktree under .claude/worktrees/).
    for parent in [REPO, *REPO.parents]:
        if (parent / ".env").exists() and (parent / ".git").exists():
            return parent / ".env"
    return REPO / ".env"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--runs", nargs="+", default=["run1", "run2", "run3", "paraphrase"])
    ap.add_argument("--pilot", type=int, default=0, help="label only the first N sample dishes into run 'pilot'")
    ap.add_argument("--env-file", type=Path, default=None)
    ap.add_argument("--out-dir", type=Path, default=OUT_DIR)
    ap.add_argument("--concurrency", type=int, default=8)
    args = ap.parse_args()

    key = load_api_key(args.env_file or _default_env_file())
    send = make_sender(key)
    dishes = load_sample()
    plan = [("pilot", "production", dishes[: args.pilot])] if args.pilot else [
        (r, "paraphrase" if r == "paraphrase" else "production", dishes) for r in args.runs
    ]
    for run_id, variant, subset in plan:
        t0 = time.time()
        s = run_study(subset, run_id, variant, args.out_dir / f"{run_id}.jsonl", send, concurrency=args.concurrency)
        s["seconds"] = round(time.time() - t0, 1)
        print(json.dumps(s))


if __name__ == "__main__":
    main()
