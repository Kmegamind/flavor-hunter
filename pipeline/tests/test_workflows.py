"""#61: the GitHub Actions workflows that run the pipeline (AC-11-05, AC-11-11).

The weekly workflow writes to the live database once the owner adds the `DATABASE_URL` secret, so its guard
rails are checked here: schedule + manual trigger only, never on forks, never two runs at once, a clear skip
(not a failure) without the secret, the secret only ever passed through `env`, and the run report uploaded.
The PR job must `dbt build` every layer (staging, intermediate, marts) on the published seed catalog.
"""

import re
from pathlib import Path

import pytest
import yaml

WORKFLOWS = Path(__file__).parents[2] / ".github" / "workflows"
REPO = "Kmegamind/flavor-hunter"


def _load(name: str) -> dict:
    return yaml.safe_load((WORKFLOWS / name).read_text(encoding="utf-8"))


def _triggers(wf: dict) -> dict:
    return wf.get("on", wf.get(True))  # YAML 1.1 reads a bare `on:` key as the boolean True


def _steps(job: dict) -> list[dict]:
    return job["steps"]


def _step(job: dict, name_part: str) -> dict:
    hits = [s for s in _steps(job) if name_part in s.get("name", "")]
    assert len(hits) == 1, f"expected one step named like {name_part!r}, found {len(hits)}"
    return hits[0]


@pytest.fixture(scope="module")
def weekly() -> dict:
    return _load("pipeline-weekly.yml")


@pytest.fixture(scope="module")
def weekly_job(weekly) -> dict:
    assert list(weekly["jobs"]) == ["weekly"]
    return weekly["jobs"]["weekly"]


def test_weekly_runs_on_a_schedule_and_by_hand_only(weekly):
    on = _triggers(weekly)
    assert set(on) == {"schedule", "workflow_dispatch"}
    assert len(on["schedule"]) == 1
    assert len(on["schedule"][0]["cron"].split()) == 5


def test_weekly_never_overlaps_and_reads_only(weekly):
    assert weekly["concurrency"]["group"] == "pipeline-weekly"
    assert weekly["concurrency"]["cancel-in-progress"] is False  # never stop a run halfway through publish
    assert weekly["permissions"] == {"contents": "read"}


def test_weekly_never_runs_on_a_fork(weekly_job):
    assert weekly_job["if"] == f"github.repository == '{REPO}'"


def test_weekly_skips_cleanly_without_the_secret(weekly_job):
    check = _step(weekly_job, "DATABASE_URL secret")
    assert check["env"]["DATABASE_URL"] == "${{ secrets.DATABASE_URL }}"
    assert '-z "$DATABASE_URL"' in check["run"]
    assert "configured=false" in check["run"] and "configured=true" in check["run"]
    assert "exit 1" not in check["run"]
    # every step after the check (except the report upload) runs only when the secret exists
    after = _steps(weekly_job)[_steps(weekly_job).index(check) + 1:]
    assert after
    for s in after:
        assert "steps.secret.outputs.configured == 'true'" in s.get("if", ""), s.get("name")


def test_weekly_runs_flavor_pipeline_all_on_the_seed_catalog(weekly_job):
    """Decision 2026-12-19: CI and the weekly run use `flavor-pipeline all`; Dagster is for viewing and by hand."""
    run = _step(weekly_job, "flavor-pipeline all")
    # owner decision 2026-12-19: the weekly run never changes the schema; a pending migration stops it
    assert "uv run --project pipeline flavor-pipeline all --no-migrate" in run["run"]
    assert "dagster" not in run["run"]
    assert run["shell"] == "bash"  # -eo pipefail: the tee below must not hide the pipeline's exit code
    assert run["env"]["DATABASE_URL"] == "${{ secrets.DATABASE_URL }}"
    # the catalog is the config default (data/seed/catalog/): no override of the catalog paths
    assert "catalog" not in run["run"].replace("data/seed/catalog", "")


def test_weekly_uploads_the_run_report_even_after_a_failure(weekly_job):
    up = _step(weekly_job, "Upload run report")
    assert up["uses"].startswith("actions/upload-artifact@")
    assert up["if"].startswith("always()")
    paths = up["with"]["path"]
    assert "run_report" in paths and "dq_report" in paths
    # reports only: staging CSVs and mart exports (catalog and external data) are not published as artifacts
    assert ".csv" not in paths


def test_secrets_reach_scripts_only_through_env():
    """`${{ secrets.X }}` pasted into a `run:` script lands in the script file; env vars do not."""
    for path in sorted(WORKFLOWS.glob("*.yml")):
        wf = yaml.safe_load(path.read_text(encoding="utf-8"))
        for job in wf["jobs"].values():
            for s in job.get("steps", []):
                assert "secrets." not in s.get("run", ""), f"{path.name}: {s.get('name')}"
                assert not re.search(r"(set -x|echo .*\$\{?DATABASE_URL)", s.get("run", "")), \
                    f"{path.name}: {s.get('name')} may print the database URL"


def test_pr_job_names_match_the_required_status_checks():
    """Branch protection on main requires these exact check names; a renamed job never reports and blocks merges."""
    jobs = _load("ci.yml")["jobs"]
    assert jobs["pipeline"]["name"] == \
        "pipeline (ruff, pytest, migrate, load + dbt build on fixtures and on the seed catalog)"


def test_pipeline_job_has_room_for_the_catalog_eligibility_step():
    assert _load("ci.yml")["jobs"]["pipeline"]["timeout-minutes"] >= 25  # main runs take 12-13 min


def test_pr_job_builds_every_dbt_layer_on_the_seed_catalog():
    job = _load("ci.yml")["jobs"]["pipeline"]
    names = [s.get("name", "") for s in _steps(job)]
    build = names.index(next(n for n in names if n.startswith("dbt build on the seed catalog")))
    check = names.index(next(n for n in names if n.startswith("Every dbt layer built")))
    assert check == build + 1
    assert _steps(job)[build]["run"].strip() == "uv run --project pipeline flavor-pipeline dbt build"
    script = _steps(job)[check]["run"]
    for layer in ("staging", "intermediate", "marts"):
        assert f'"{layer}"' in script


REQUIRED_CHECKS = {
    "web": "web (lint, unit, build, e2e)",
    "pipeline": "pipeline (ruff, pytest, migrate, load + dbt build on fixtures and on the seed catalog)",
    "secrets": "secrets (gitleaks over full git history)",
    "docs": "docs (English-only check)",
}


def test_all_four_required_check_names_are_kept():
    jobs = _load("ci.yml")["jobs"]
    assert {key: jobs[key]["name"] for key in REQUIRED_CHECKS} == REQUIRED_CHECKS


def test_docs_only_prs_skip_only_the_web_and_pipeline_jobs():
    """Owner decision 2026-12-19: a docs-only PR runs secrets + docs (about a minute); a skipped job reports success.
    Owner decision 2026-12-25: the pipeline job has its own flag, so app-only PRs skip it too."""
    jobs = _load("ci.yml")["jobs"]
    assert jobs["web"]["needs"] == "changes"
    assert jobs["web"]["if"] == "needs.changes.outputs.code == 'true'"
    assert jobs["pipeline"]["needs"] == "changes"
    assert jobs["pipeline"]["if"] == "needs.changes.outputs.pipeline == 'true'"
    for key in ("secrets", "docs"):
        assert "if" not in jobs[key] and "needs" not in jobs[key]


def test_pipeline_pytest_runs_in_parallel_workers():
    """Owner decision 2026-12-25: pytest runs with 4 xdist workers (about 20 min serial on PR #277)."""
    step = _step(_load("ci.yml")["jobs"]["pipeline"], "Tests (pytest")
    assert step["run"].split()[-2:] == ["-n", "4"]


def _detect(tmp_path, event: str, changed: list[str]) -> str:
    import os
    import subprocess

    script = next(s for s in _load("ci.yml")["jobs"]["changes"]["steps"] if s.get("id") == "detect")["run"]
    fake = tmp_path / "bin"
    fake.mkdir(exist_ok=True)
    (fake / "git").write_text("#!/bin/sh\nprintf '%s' \"$FAKE_DIFF\"\n", encoding="utf-8")
    (fake / "git").chmod(0o755)
    out = tmp_path / "out"
    out.write_text("", encoding="utf-8")
    env = {**os.environ, "PATH": f"{fake}:{os.environ['PATH']}", "EVENT": event, "BASE": "b", "HEAD": "h",
           "GITHUB_OUTPUT": str(out), "FAKE_DIFF": "\n".join(changed)}
    subprocess.run(["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", script], env=env, check=True,
                   capture_output=True)
    return out.read_text(encoding="utf-8").strip()


@pytest.mark.parametrize(
    ("event", "changed", "expected"),
    [
        ("pull_request", ["docs/decisions.md", "README.md", "docs/features/02-today.md"], "code=false\npipeline=false"),
        ("pull_request", ["docs/DESIGN.md"], "code=true\npipeline=false"),  # the token check reads DESIGN.md
        ("pull_request", ["docs/known-issues.md", "apps/web/src/lib/routes.ts"], "code=true\npipeline=false"),
        ("pull_request", ["apps/web/src/features/feedback/Feedback.tsx"], "code=true\npipeline=false"),
        # the catalog-wide eligibility and safety tests the pipeline job runs import the engine
        ("pull_request", ["apps/web/src/engine/eligibility/eligibility.ts"], "code=true\npipeline=true"),
        ("pull_request", ["apps/web/src/engine/today/slots.ts"], "code=true\npipeline=true"),
        ("pull_request", ["apps/web/scripts/test-catalog.mts"], "code=true\npipeline=true"),
        ("pull_request", ["apps/web/package-lock.json"], "code=true\npipeline=true"),
        ("pull_request", ["apps/web/vitest.config.mts"], "code=true\npipeline=true"),
        ("pull_request", ["supabase/migrations/20990101000000_x.sql"], "code=true\npipeline=true"),
        ("pull_request", ["pipeline/src/flavor_pipeline/cli.py"], "code=true\npipeline=true"),
        ("pull_request", ["docs/sprints/backlog.yaml"], "code=true\npipeline=true"),
        ("push", ["docs/decisions.md"], "code=true\npipeline=true"),  # main always runs everything
    ],
)
def test_change_detection(tmp_path, event, changed, expected):
    assert _detect(tmp_path, event, changed) == expected
