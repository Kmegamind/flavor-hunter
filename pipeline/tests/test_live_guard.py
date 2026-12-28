"""Guards of the live-step helper scripts in scripts/live/ (#353). Never connects to a database.

require_recent_backup and require_reviewed_head run against throwaway folders, a throwaway git repo with a bare
origin, and a fake `gh` on PATH. The script tests run each script in a subprocess and check that it refuses before it
reads the live env file or opens a connection.
"""

import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

LIVE = Path(__file__).resolve().parents[2] / "scripts" / "live"
sys.path.insert(0, str(LIVE))

import live_guard  # noqa: E402

GREEN = [{"name": c, "conclusion": "SUCCESS"} for c in live_guard.REQUIRED_CHECKS]


def refused(fn, *args) -> str:
    with pytest.raises(SystemExit) as e:
        fn(*args)
    assert str(e.value).startswith("REFUSED: ")
    return str(e.value)


# --- require_recent_backup ---------------------------------------------------------------------------------------


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    r = tmp_path / "flavor-hunter"
    r.mkdir()
    (tmp_path / "live-backups").mkdir()
    return r


def dump(repo: Path, name: str, size: int = 10, age_s: float = 0) -> Path:
    f = repo.parent / "live-backups" / name
    f.write_bytes(b"x" * size)
    t = time.time() - age_s
    os.utime(f, (t, t))
    return f


def test_backup_flag_is_required(repo: Path):
    assert "--backup <label>" in refused(live_guard.require_recent_backup, str(repo), ["wt"])
    assert "--backup <label>" in refused(live_guard.require_recent_backup, str(repo), ["wt", "--backup"])


def test_recent_non_empty_backup_passes_and_is_taken_out_of_args(repo: Path, capsys):
    dump(repo, "pr362-20261228T100000Z.dump", age_s=60)
    rest = live_guard.require_recent_backup(str(repo), ["wt", "--backup", "pr362", "log.txt"])
    assert rest == ["wt", "log.txt"]
    assert "backup ok: pr362-20261228T100000Z.dump" in capsys.readouterr().out


@pytest.mark.parametrize(
    "name,size,age_s",
    [
        ("pr362-a.dump", 10, 2 * 3600 + 60),  # older than 2 hours
        ("pr362-a.dump", 0, 60),  # empty
        ("pr361-a.dump", 10, 60),  # another PR's label
        ("pr362-a.sql", 10, 60),  # not a .dump
    ],
)
def test_old_empty_or_foreign_backup_refuses(repo: Path, name: str, size: int, age_s: float):
    dump(repo, name, size, age_s)
    msg = refused(live_guard.require_recent_backup, str(repo), ["wt", "--backup", "pr362"])
    assert "no backup 'pr362-*.dump'" in msg


def test_backup_inside_the_repo_does_not_count(repo: Path):
    (repo / "live-backups").mkdir()
    (repo / "live-backups" / "pr362-a.dump").write_bytes(b"x" * 10)
    refused(live_guard.require_recent_backup, str(repo), ["wt", "--backup", "pr362"])


# --- require_reviewed_head ---------------------------------------------------------------------------------------


def git(cwd: Path, *a: str) -> str:
    return subprocess.run(["git", "-C", str(cwd), *a], capture_output=True, text=True, check=True).stdout.strip()


@pytest.fixture
def wt(tmp_path: Path, monkeypatch) -> Path:
    """A clean worktree on branch feat/1-x, pushed to a bare origin, with a fake gh on PATH."""
    origin, w = tmp_path / "origin.git", tmp_path / "wt"
    subprocess.run(["git", "init", "-q", "--bare", str(origin)], check=True)
    subprocess.run(["git", "init", "-q", "-b", "feat/1-x", str(w)], check=True)
    for k, v in (("user.email", "t@example.com"), ("user.name", "t"), ("commit.gpgsign", "false")):
        git(w, "config", k, v)
    for d in ("supabase", "pipeline", "data", "docs"):
        (w / d).mkdir()
        (w / d / "f.txt").write_text("1\n")
    git(w, "add", "-A")
    git(w, "commit", "-q", "-m", "init")
    git(w, "remote", "add", "origin", str(origin))
    git(w, "push", "-q", "origin", "feat/1-x")
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    gh = bin_dir / "gh"
    gh.write_text('#!/bin/sh\ncat "$FAKE_GH_OUT"\necho "$FAKE_GH_ERR" >&2\nexit "${FAKE_GH_CODE:-0}"\n')
    gh.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setenv("FAKE_GH_OUT", str(tmp_path / "gh.json"))
    set_prs(w, [{"number": 7, "headRefOid": git(w, "rev-parse", "HEAD"), "statusCheckRollup": GREEN}])
    return w


def set_prs(w: Path, prs: list) -> None:
    (w.parent / "gh.json").write_text(json.dumps(prs))


def test_clean_pushed_head_of_one_green_pr_passes(wt: Path, capsys):
    live_guard.require_reviewed_head(str(wt))
    assert "PR ok: #7" in capsys.readouterr().out


def test_missing_worktree_refuses(tmp_path: Path):
    assert "does not exist" in refused(live_guard.require_reviewed_head, str(tmp_path / "nope"))


@pytest.mark.parametrize("change", ["modified", "untracked"])
@pytest.mark.parametrize("folder", ["supabase", "pipeline", "data"])
def test_dirty_guarded_folder_refuses(wt: Path, folder: str, change: str):
    if change == "modified":
        (wt / folder / "f.txt").write_text("2\n")
    else:
        (wt / folder / "new.sql").write_text("drop table x\n")
    assert "uncommitted or untracked" in refused(live_guard.require_reviewed_head, str(wt))


def test_changes_outside_the_guarded_folders_do_not_block(wt: Path):
    (wt / "docs" / "notes.md").write_text("scratch\n")
    live_guard.require_reviewed_head(str(wt))


def test_branch_not_on_origin_refuses(wt: Path):
    git(wt, "checkout", "-q", "-b", "feat/2-local")
    assert "is not on origin" in refused(live_guard.require_reviewed_head, str(wt))


def test_unpushed_commit_refuses(wt: Path):
    git(wt, "commit", "-q", "--allow-empty", "-m", "local only")
    assert "push it first" in refused(live_guard.require_reviewed_head, str(wt))


def test_gh_failure_refuses(wt: Path, monkeypatch):
    monkeypatch.setenv("FAKE_GH_CODE", "1")
    monkeypatch.setenv("FAKE_GH_ERR", "not logged in")
    assert "not logged in" in refused(live_guard.require_reviewed_head, str(wt))


@pytest.mark.parametrize("count", [0, 2])
def test_not_exactly_one_open_pr_at_head_refuses(wt: Path, count: int):
    head = git(wt, "rev-parse", "HEAD")
    set_prs(wt, [{"number": n, "headRefOid": head, "statusCheckRollup": GREEN} for n in range(count)])
    assert "not the head of exactly one open pull request" in refused(live_guard.require_reviewed_head, str(wt))


def test_pr_at_an_older_commit_does_not_count(wt: Path):
    set_prs(wt, [{"number": 7, "headRefOid": "0" * 40, "statusCheckRollup": GREEN}])
    refused(live_guard.require_reviewed_head, str(wt))


@pytest.mark.parametrize(
    "rollup,expect",
    [
        (GREEN[:3], "docs (English-only check): missing"),
        ([*GREEN[:3], {"name": GREEN[3]["name"], "conclusion": "FAILURE"}], "FAILURE"),
        ([*GREEN[:3], {"name": GREEN[3]["name"], "conclusion": None, "status": "IN_PROGRESS"}], "None"),
        ([*GREEN[1:], {"context": GREEN[0]["name"], "state": "PENDING"}], "PENDING"),
    ],
)
def test_required_check_not_green_refuses(wt: Path, rollup: list, expect: str):
    set_prs(wt, [{"number": 7, "headRefOid": git(wt, "rev-parse", "HEAD"), "statusCheckRollup": rollup}])
    msg = refused(live_guard.require_reviewed_head, str(wt))
    assert "PR #7 required checks are not all green" in msg and expect in msg


def test_status_context_checks_count_as_green(wt: Path):
    rollup = [{"context": c, "state": "SUCCESS"} for c in live_guard.REQUIRED_CHECKS]
    set_prs(wt, [{"number": 7, "headRefOid": git(wt, "rev-parse", "HEAD"), "statusCheckRollup": rollup}])
    live_guard.require_reviewed_head(str(wt))


# --- the scripts refuse before reading the live env file or connecting ---------------------------------------------


def run_script(name: str, *args: str, cwd: Path) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, str(LIVE / name), *args], cwd=cwd, capture_output=True, text=True)


@pytest.mark.parametrize("name,extra", [("live_migrate_wt.py", []), ("live_run.py", ["log.txt"])])
def test_migrate_and_run_refuse_without_a_backup_before_reading_the_env_file(repo: Path, name: str, extra: list):
    # No env file exists in `repo`: reaching the point where it is read would raise FileNotFoundError instead.
    p = run_script(name, str(repo), str(repo), *extra, cwd=repo)
    assert p.returncode != 0
    assert "REFUSED: pass --backup <label>" in p.stderr
    assert "FileNotFoundError" not in p.stderr


@pytest.mark.parametrize("name,extra", [("live_migrate_wt.py", []), ("live_run.py", ["log.txt"])])
def test_migrate_and_run_refuse_an_unreviewed_worktree_after_the_backup_check(repo: Path, name: str, extra: list):
    dump(repo, "pr9-a.dump", age_s=60)
    p = run_script(name, str(repo), str(repo.parent / "missing-wt"), *extra, "--backup", "pr9", cwd=repo)
    assert p.returncode != 0
    assert "backup ok: pr9-a.dump" in p.stdout
    assert "REFUSED: worktree" in p.stderr and "does not exist" in p.stderr


def test_read_only_query_script_refuses_more_than_one_statement_before_connecting(repo: Path):
    # Port 9 on localhost: if the script tried to connect it would print ERROR, not REFUSED.
    (repo / ".env.live").write_text("DATABASE_URL=postgresql://127.0.0.1:9/none\n")
    p = run_script("live_ro_q.py", str(repo), "select 1", "select 1; delete from x", cwd=repo)
    assert p.returncode != 0
    assert "REFUSED: one statement per query argument" in p.stderr
    assert "ERROR" not in p.stdout


def test_read_only_query_script_uses_a_read_only_rolled_back_connection():
    src = (LIVE / "live_ro_q.py").read_text()
    assert 'options="-c default_transaction_read_only=on"' in src
    assert "conn.transaction(force_rollback=True)" in src
    assert 'conn.execute("set transaction read only")' in src


def test_no_database_url_or_password_is_committed_in_the_scripts():
    for f in LIVE.glob("*.py"):
        src = f.read_text()
        assert "postgres://" not in src and "postgresql://" not in src, f.name
        assert '".env.live"' in src or f.name == "live_guard.py", f.name
