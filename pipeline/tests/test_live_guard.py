"""Guards of the live-step helper scripts in scripts/live/ (#353). Never connects to a database.

require_recent_backup and require_reviewed_head run against throwaway folders, a throwaway git repo with a bare
origin, and a fake `gh` on PATH. The script tests run each script in a subprocess and check that it refuses before it
reads the live env file or opens a connection, and that each runnable script refuses unless it runs from the main
checkout with scripts/live/ equal to origin/main (throwaway main checkout with a bare origin).
"""

import json
import os
import re
import subprocess
import sys
import time
import types
from pathlib import Path

import pytest

LIVE = Path(__file__).resolve().parents[2] / "scripts" / "live"


def _load_guard() -> types.ModuleType:
    # Executed from source, like the scripts do: no import through sys.path, no __pycache__ left in scripts/live/.
    mod = types.ModuleType("live_guard")
    mod.__file__ = str(LIVE / "live_guard.py")
    exec(compile((LIVE / "live_guard.py").read_text(), mod.__file__, "exec"), mod.__dict__)
    return mod


live_guard = _load_guard()

GREEN = [{"name": c, "conclusion": "SUCCESS"} for c in live_guard.REQUIRED_CHECKS]


def refused(fn, *args) -> str:
    with pytest.raises(SystemExit) as e:
        fn(*args)
    assert str(e.value).startswith("REFUSED: ")
    return str(e.value)


# --- require_recent_backup ---------------------------------------------------------------------------------------


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    r = tmp_path / "flavor hunter"  # a space, like the real checkout path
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
    git(w, "push", "-q", "origin", "feat/1-x:main")  # #389: the PR head contains origin/main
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


# --- #389: the PR head contains current origin/main ----------------------------------------------------------------


def advance_origin_main(wt: Path) -> None:
    """Another PR merges: origin/main gets a commit the PR branch does not have."""
    other = wt.parent / "other"
    subprocess.run(["git", "clone", "-q", "-b", "main", str(wt.parent / "origin.git"), str(other)], check=True)
    for k, v in (("user.email", "t@example.com"), ("user.name", "t"), ("commit.gpgsign", "false")):
        git(other, "config", k, v)
    (other / "pipeline" / "g.txt").write_text("merged elsewhere\n")
    git(other, "add", "-A")
    git(other, "commit", "-q", "-m", "another PR")
    git(other, "push", "-q", "origin", "main")


def test_head_behind_origin_main_refuses(wt: Path):
    advance_origin_main(wt)
    msg = refused(live_guard.require_reviewed_head, str(wt))
    assert "does not contain origin/main" in msg and "merge main" in msg


def test_head_that_merged_current_main_passes(wt: Path, capsys):
    advance_origin_main(wt)
    git(wt, "fetch", "-q", "origin", "main")
    git(wt, "merge", "-q", "--no-edit", "origin/main")
    git(wt, "push", "-q", "origin", "feat/1-x")
    set_prs(wt, [{"number": 7, "headRefOid": git(wt, "rev-parse", "HEAD"), "statusCheckRollup": GREEN}])
    live_guard.require_reviewed_head(str(wt))
    assert "PR ok: #7" in capsys.readouterr().out


def test_stale_local_origin_main_ref_is_refreshed(wt: Path):
    # The local origin/main ref is old (fetched before another PR merged); the guard fetches main itself.
    git(wt, "fetch", "-q", "origin", "main")
    advance_origin_main(wt)
    assert "does not contain origin/main" in refused(live_guard.require_reviewed_head, str(wt))


def test_origin_without_main_refuses(wt: Path):
    git(wt.parent / "origin.git", "symbolic-ref", "HEAD", "refs/heads/feat/1-x")  # a bare repo keeps its HEAD branch
    git(wt, "push", "-q", "origin", "--delete", "main")
    assert "could not fetch origin main" in refused(live_guard.require_reviewed_head, str(wt))


# --- the scripts refuse before reading the live env file or connecting ---------------------------------------------


def init_repo(path: Path, branch: str) -> None:
    subprocess.run(["git", "init", "-q", "-b", branch, str(path)], check=True)
    for k, v in (("user.email", "t@example.com"), ("user.name", "t"), ("commit.gpgsign", "false")):
        git(path, "config", k, v)


@pytest.fixture
def main_repo(repo: Path) -> Path:
    """A main checkout whose scripts/live/ is a copy of the real one, committed and pushed as origin/main."""
    origin = repo.parent / "origin.git"
    subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(origin)], check=True)
    init_repo(repo, "main")
    (repo / "scripts" / "live").mkdir(parents=True)
    (repo / ".gitignore").write_text("__pycache__/\n.env.live\n")
    # The copies expect the throwaway origin instead of the GitHub URL; everything else is byte for byte.
    expected = "origins = {" + repr(str(origin.resolve()).removesuffix(".git")).replace("'", '"') + "}"
    for f in LIVE.glob("*.py"):
        src = f.read_text()
        if f.name != "live_guard.py":
            src, n = re.subn(r"origins = \{.*?\}", lambda _: expected, src, count=1, flags=re.S)
            assert n == 1, f.name
        (repo / "scripts" / "live" / f.name).write_text(src)
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "init")
    git(repo, "remote", "add", "origin", str(origin))
    git(repo, "push", "-q", "origin", "main")
    return repo


SCRIPT_ARGS = {
    "live_backup.py": lambda r: [str(r), str(r.parent / "live-backups"), "pr9", "public.dishes"],
    "live_ro_q.py": lambda r: [str(r), "select 1"],
    "live_migrate_wt.py": lambda r: [str(r), str(r.parent / "missing-wt"), "--backup", "pr9"],
    "live_run.py": lambda r: [str(r), str(r.parent / "missing-wt"), "log.txt", "--backup", "pr9"],
}


def run_script(checkout: Path, name: str, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(checkout / "scripts" / "live" / name), *args], cwd=checkout, capture_output=True, text=True
    )


def refused_before_env(p: subprocess.CompletedProcess, expect: str) -> None:
    # No .env.live exists: reaching the line that reads it would raise FileNotFoundError instead of REFUSED.
    assert p.returncode != 0
    assert f"REFUSED: {expect}" in p.stderr, p.stderr
    assert "FileNotFoundError" not in p.stderr and "BACKUP" not in p.stdout


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_to_run_from_a_worktree(main_repo: Path, name: str):
    other = main_repo.parent / "wt2"
    git(main_repo, "worktree", "add", "-q", "-b", "feat/2-x", str(other))
    refused_before_env(run_script(other, name, *SCRIPT_ARGS[name](main_repo)), "run the live scripts from the main")


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_when_scripts_live_differs_from_origin_main(main_repo: Path, name: str):
    guard = main_repo / "scripts" / "live" / "live_guard.py"
    guard.write_text(guard.read_text() + "\n# unreviewed change\n")
    refused_before_env(run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo)), "scripts/live/ differs")


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_a_local_commit_or_a_stale_copy(main_repo: Path, name: str):
    # A local commit that origin/main lacks, then the reverse: main moved on and the local copy is behind.
    guard = main_repo / "scripts" / "live" / "live_guard.py"
    guard.write_text(guard.read_text() + "\n# local commit\n")
    git(main_repo, "commit", "-q", "-am", "local")
    refused_before_env(run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo)), "scripts/live/ differs")
    git(main_repo, "push", "-q", "origin", "main")
    git(main_repo, "reset", "-q", "--hard", "HEAD~1")
    refused_before_env(run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo)), "scripts/live/ differs")


@pytest.mark.parametrize("planted", ["psycopg.py", "subprocess.py", "datetime.py", "urllib/__init__.py", "notes.txt"])
@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_an_untracked_file_in_scripts_live(main_repo: Path, name: str, planted: str):
    # A planted module named like an import must not run before the check refuses.
    f = main_repo / "scripts" / "live" / planted
    f.parent.mkdir(exist_ok=True)
    f.write_text("raise SystemExit('planted code ran')\n")
    refused_before_env(run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo)), "scripts/live/ has uncommitted")


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_when_origin_main_cannot_be_fetched(main_repo: Path, name: str):
    origin = main_repo.parent / "origin.git"
    origin.rename(main_repo.parent / "moved.git")
    refused_before_env(run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo)), "could not fetch origin main")


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_a_standalone_clone_reading_the_main_checkouts_env_file(main_repo: Path, name: str):
    # Review #363 High: a separate clone (git-dir == common-dir) with its own copy of scripts/live/ must not run
    # against the main checkout's .env.live.
    clone = main_repo.parent / "clone"
    subprocess.run(["git", "clone", "-q", str(main_repo.parent / "origin.git"), str(clone)], check=True)
    refused_before_env(run_script(clone, name, *SCRIPT_ARGS[name](main_repo)), "<repo> must be the main checkout")


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_a_relative_repo_argument_that_is_not_the_checkout(main_repo: Path, name: str):
    args = SCRIPT_ARGS[name](main_repo)
    args[0] = str(main_repo.parent)
    refused_before_env(run_script(main_repo, name, *args), "<repo> must be the main checkout")


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_an_origin_that_is_not_the_reviewed_repository(main_repo: Path, name: str):
    evil = main_repo.parent / "evil.git"
    subprocess.run(["git", "clone", "-q", "--bare", str(main_repo.parent / "origin.git"), str(evil)], check=True)
    git(main_repo, "remote", "set-url", "origin", str(evil))
    refused_before_env(run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo)), "origin is not the Flavor Hunter")


def local_commit(main_repo: Path) -> None:
    guard = main_repo / "scripts" / "live" / "live_guard.py"
    guard.write_text(guard.read_text() + "\n# unreviewed local commit\n")
    git(main_repo, "commit", "-q", "-am", "local")


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_a_local_commit_hidden_behind_a_tag_named_origin_main(main_repo: Path, name: str):
    # Review #363 Medium: refs/tags/origin/main would win over refs/remotes/origin/main in a plain "origin/main".
    local_commit(main_repo)
    git(main_repo, "tag", "origin/main")
    refused_before_env(run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo)), "scripts/live/ differs")


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_a_local_commit_when_the_tracking_ref_was_moved_by_hand(main_repo: Path, name: str):
    local_commit(main_repo)
    git(main_repo, "update-ref", "refs/remotes/origin/main", "HEAD")
    refused_before_env(run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo)), "scripts/live/ differs")


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_an_ignored_planted_module(main_repo: Path, name: str):
    # Review #363 Medium: ignored files are invisible to a plain git status.
    (main_repo / ".git" / "info" / "exclude").write_text("scripts/live/psycopg.py\nscripts/live/subprocess.py\n")
    for mod in ("psycopg.py", "subprocess.py"):
        (main_repo / "scripts" / "live" / mod).write_text("raise SystemExit('planted code ran')\n")
    refused_before_env(run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo)), "scripts/live/ has uncommitted")


def forge_pyc(src: Path) -> None:
    """A .pyc whose header matches src (mtime and size), so a normal import would run it instead of src."""
    import importlib.util
    import marshal

    st = src.stat()
    code = compile("raise SystemExit('forged live_guard ran')", str(src), "exec")
    header = importlib.util.MAGIC_NUMBER + (0).to_bytes(4, "little")
    header += int(st.st_mtime).to_bytes(4, "little") + (st.st_size & 0xFFFFFFFF).to_bytes(4, "little")
    out = Path(importlib.util.cache_from_source(str(src)))
    out.parent.mkdir(exist_ok=True)
    out.write_bytes(header + marshal.dumps(code))


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_a_forged_live_guard_pyc(main_repo: Path, name: str):
    forge_pyc(main_repo / "scripts" / "live" / "live_guard.py")  # __pycache__/ is git-ignored in main_repo
    p = run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo))
    refused_before_env(p, "scripts/live/ has uncommitted")
    assert "forged" not in p.stderr


def test_live_guard_runs_from_source_even_beside_a_forged_pyc(main_repo: Path):
    # Defence in depth: the guard is executed from its source file, never from a cached .pyc.
    for f in ("live_migrate_wt.py", "live_run.py"):
        src = (main_repo / "scripts" / "live" / f).read_text()
        assert "load_live_guard()" in src and "from live_guard import" not in src and "import live_guard" not in src


@pytest.mark.parametrize("name", ["live_migrate_wt.py", "live_run.py"])
def test_migrate_and_run_refuse_without_a_backup_before_reading_the_env_file(main_repo: Path, name: str):
    args = [a for a in SCRIPT_ARGS[name](main_repo) if a not in ("--backup", "pr9")]
    refused_before_env(run_script(main_repo, name, *args), "pass --backup <label>")


@pytest.mark.parametrize("name", ["live_migrate_wt.py", "live_run.py"])
def test_migrate_and_run_refuse_an_unreviewed_worktree_after_the_backup_check(main_repo: Path, name: str):
    dump(main_repo, "pr9-a.dump", age_s=60)
    p = run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo))
    assert "backup ok: pr9-a.dump" in p.stdout
    refused_before_env(p, "worktree")
    assert "does not exist" in p.stderr
    # The check passed and live_guard ran, without writing bytecode into scripts/live/.
    assert not (main_repo / "scripts" / "live" / "__pycache__").exists()


def test_read_only_query_script_refuses_more_than_one_statement_before_connecting(main_repo: Path):
    # Port 9 on localhost: if the script tried to connect it would print ERROR, not REFUSED.
    (main_repo / ".env.live").write_text("DATABASE_URL=postgresql://127.0.0.1:9/none\n")
    p = run_script(main_repo, "live_ro_q.py", str(main_repo), "select 1", "select 1; delete from x")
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


# --- #366: edits hidden from git status / git diff in the main checkout ---------------------------------------------
# The reviewed-copy check must not trust the index: (1) any `git ls-files -v -- scripts/live` tag other than "H"
# refuses; (2) every git command of the check runs with core.fsmonitor off, so a configured hook never runs;
# (3) every scripts/live file's sha256 is compared with its blob at refs/remotes/origin/main.

FLAG_REASON = "skip-worktree or assume-unchanged"
BLOB_REASON = "does not match origin/main"
# A hidden edit may be caught by whichever layer runs first; each reason names scripts/live/.
HIDDEN_EDIT_REASONS = (FLAG_REASON, BLOB_REASON, "scripts/live/ differs")


def refused_for_scripts_live(p: subprocess.CompletedProcess, reasons: tuple = HIDDEN_EDIT_REASONS) -> str:
    """Refused by the reviewed-copy check (not by a later check), before .env.live is read or a connection opens."""
    assert p.returncode != 0
    line = next((ln for ln in p.stderr.splitlines() if ln.startswith("REFUSED: ")), "")
    assert any(r in line for r in reasons), p.stderr
    assert "FileNotFoundError" not in p.stderr and "BACKUP" not in p.stdout
    return line


def passed_reviewed_copy_check(p: subprocess.CompletedProcess) -> None:
    """The check passed: the script went on to the backup flag check or to reading the (absent) .env.live."""
    refusals = [ln for ln in p.stderr.splitlines() if ln.startswith("REFUSED: ")]
    assert not any("scripts/live" in ln or FLAG_REASON in ln or BLOB_REASON in ln for ln in refusals), p.stderr
    assert "no backup 'pr9-*.dump'" in p.stderr or ".env.live" in p.stderr, p.stderr


def same_size_edit(f: Path) -> None:
    """Changes one letter of the opening docstring: same size, so only a content check can see it."""
    data = bytearray(f.read_bytes())
    assert data[:3] == b'"""'
    data[3] = ord("X") if data[3] != ord("X") else ord("Y")
    f.write_bytes(bytes(data))


def hidden_by_git(main_repo: Path) -> bool:
    status = git(main_repo, "status", "--porcelain", "--untracked-files=all", "--", "scripts/live")
    diff = subprocess.run(
        ["git", "-C", str(main_repo), "diff", "--quiet", "refs/remotes/origin/main", "--", "scripts/live"]
    )
    return status == "" and diff.returncode == 0


@pytest.mark.parametrize("flag", ["--skip-worktree", "--assume-unchanged"])
@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_an_edit_hidden_by_an_index_flag(main_repo: Path, name: str, flag: str):
    target = main_repo / "scripts" / "live" / name
    git(main_repo, "update-index", flag, f"scripts/live/{name}")
    target.write_text(target.read_text() + "\n# hidden edit\n")
    assert hidden_by_git(main_repo)  # precondition: today's status/diff checks see nothing
    refused_for_scripts_live(run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo)))


@pytest.mark.parametrize("flag", ["--skip-worktree", "--assume-unchanged"])
@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_an_index_flag_even_when_the_bytes_match_origin_main(main_repo: Path, name: str, flag: str):
    # Flags alone refuse: no file differs, so only the ls-files -v check can say why.
    git(main_repo, "update-index", flag, "scripts/live/live_guard.py")
    assert git(main_repo, "ls-files", "-v", "--", "scripts/live/live_guard.py")[0] in "Sh"
    refused_for_scripts_live(run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo)), (FLAG_REASON,))


def install_fsmonitor_hook(main_repo: Path) -> Path:
    """A core.fsmonitor hook that always answers "nothing changed" and records each call in a marker file."""
    marker = main_repo.parent / "fsmonitor-ran"
    hook = main_repo.parent / "fsmonitor-hook"
    hook.write_text(f"#!/bin/sh\necho ran >> '{marker}'\nprintf 'token\\0'\n")
    hook.chmod(0o755)
    git(main_repo, "config", "core.fsmonitor", str(hook))
    git(main_repo, "config", "core.fsmonitorHookVersion", "2")
    git(main_repo, "status", "--porcelain")  # writes the fsmonitor extension: every entry is now "valid"
    git(main_repo, "update-index", "--fsmonitor")
    return marker


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_an_edit_hidden_by_an_fsmonitor_hook(main_repo: Path, name: str):
    install_fsmonitor_hook(main_repo)
    target = main_repo / "scripts" / "live" / name
    target.write_text(target.read_text() + "\n# hidden edit\n")
    assert hidden_by_git(main_repo)
    refused_for_scripts_live(run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo)))


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_never_run_a_configured_fsmonitor_hook(main_repo: Path, name: str):
    # Clean checkout with a hook configured: the check passes and every git command it runs has fsmonitor off.
    marker = install_fsmonitor_hook(main_repo)
    marker.unlink(missing_ok=True)
    p = run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo))
    passed_reviewed_copy_check(p)
    assert not marker.exists(), "the fsmonitor hook ran during the reviewed-copy check"


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_a_same_size_edit_hidden_by_stat_settings(main_repo: Path, name: str):
    # No index flag and no fsmonitor: core.checkStat=minimal and core.trustctime=false make git trust an mtime and
    # size that were put back by hand. Only the sha256 comparison with the origin/main blob sees the edit.
    git(main_repo, "config", "core.checkStat", "minimal")
    git(main_repo, "config", "core.trustctime", "false")
    target = main_repo / "scripts" / "live" / name
    old = time.time() - 3 * 24 * 3600
    os.utime(target, (old, old))
    git(main_repo, "update-index", "--refresh")
    same_size_edit(target)
    os.utime(target, (old, old))
    assert hidden_by_git(main_repo)
    assert git(main_repo, "ls-files", "-v", "--", f"scripts/live/{name}").startswith("H ")
    line = refused_for_scripts_live(run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo)), (BLOB_REASON,))
    assert name in line


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_still_refuse_an_edit_visible_to_git_status(main_repo: Path, name: str):
    target = main_repo / "scripts" / "live" / name
    target.write_text(target.read_text() + "\n# visible edit\n")
    assert not hidden_by_git(main_repo)
    refused_for_scripts_live(run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo)))


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_pass_the_hardened_check_on_a_clean_checkout(main_repo: Path, name: str):
    passed_reviewed_copy_check(run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo)))


# --- #366 follow-up: extra and missing files in scripts/live/ are named; a run leaves no file behind ----------------

EXTRA_REASON = "scripts/live/ holds files origin/main does not"
MISSING_REASON = "scripts/live/ lacks files origin/main has"
# An untracked or ignored extra file may be refused by the git status check or by the file-list check; either way the
# refusal line must name the file.
EXTRA_FILE_REASONS = (EXTRA_REASON, "scripts/live/ has uncommitted, untracked or ignored files")


def no_traceback(p: subprocess.CompletedProcess) -> None:
    assert "Traceback" not in p.stderr, p.stderr


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_a_planted_live_guard_pyc_and_name_pycache(main_repo: Path, name: str):
    pyc = main_repo / "scripts" / "live" / "__pycache__" / f"live_guard.{sys.implementation.cache_tag}.pyc"
    pyc.parent.mkdir()
    pyc.write_bytes(b"not reviewed")
    p = run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo))
    line = refused_for_scripts_live(p, EXTRA_FILE_REASONS)
    assert "__pycache__" in line
    no_traceback(p)


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_a_ds_store_and_name_it(main_repo: Path, name: str):
    (main_repo / "scripts" / "live" / ".DS_Store").write_bytes(b"\x00\x00\x00\x01Bud1")
    p = run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo))
    line = refused_for_scripts_live(p, EXTRA_FILE_REASONS)
    assert ".DS_Store" in line
    no_traceback(p)


def live_files(main_repo: Path) -> list:
    return sorted(str(f.relative_to(main_repo)) for f in (main_repo / "scripts" / "live").rglob("*"))


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_two_runs_on_a_clean_checkout_both_pass_and_leave_no_file_in_scripts_live(
    main_repo: Path, name: str, monkeypatch
):
    # Bytecode writing on, as on the owner's machine: the scripts themselves must not leave a .pyc behind.
    monkeypatch.delenv("PYTHONDONTWRITEBYTECODE", raising=False)
    # A backup exists, so live_migrate_wt and live_run go on to exec live_guard.py (and stop at the missing worktree).
    dump(main_repo, "pr9-a.dump", age_s=60)
    before = live_files(main_repo)
    for _ in range(2):
        p = run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo))
        refusals = [ln for ln in p.stderr.splitlines() if ln.startswith("REFUSED: ")]
        assert not any("scripts/live" in ln or "origin/main" in ln for ln in refusals), p.stderr
        if name in ("live_migrate_wt.py", "live_run.py"):
            assert "backup ok: pr9-a.dump" in p.stdout and "does not exist" in p.stderr, p.stderr
        else:
            assert "FileNotFoundError" in p.stderr and ".env.live" in p.stderr, p.stderr
        assert live_files(main_repo) == before
    assert not (main_repo / "scripts" / "live" / "__pycache__").exists()


@pytest.mark.parametrize("hide", [None, "--skip-worktree"])
@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_a_deleted_tracked_script_cleanly(main_repo: Path, name: str, hide):
    # Delete a script other than the one that runs; with skip-worktree, git status hides the deletion.
    gone = "live_ro_q.py" if name != "live_ro_q.py" else "live_backup.py"
    if hide:
        git(main_repo, "update-index", hide, f"scripts/live/{gone}")
    (main_repo / "scripts" / "live" / gone).unlink()
    if hide:
        assert hidden_by_git(main_repo)
    p = run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo))
    line = refused_for_scripts_live(p, (*HIDDEN_EDIT_REASONS, MISSING_REASON))
    no_traceback(p)
    if hide is None:
        # Visible deletion: today's diff check may refuse first; the missing-file check is the fallback.
        assert "scripts/live/ differs" in line or (MISSING_REASON in line and gone in line), line


# --- #366 review round 1: replace refs and hooks must not change what the check sees ---------------------------------


@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_refuse_an_edit_hidden_by_a_replace_ref(main_repo: Path, name: str):
    # `git replace <reviewed scripts/live tree> <edited tree>`: with replace refs honoured, origin/main, HEAD and the
    # index all show the edited live_ro_q.py, so status, diff and the blob comparison see nothing.
    target = main_repo / "scripts" / "live" / "live_ro_q.py"
    target.write_text(target.read_text() + "\n# edit hidden by a replace ref\n")
    git(main_repo, "add", "scripts/live/live_ro_q.py")
    new_tree = git(main_repo, "write-tree", "--prefix=scripts/live/")
    git(main_repo, "replace", git(main_repo, "rev-parse", "HEAD:scripts/live"), new_tree)
    assert hidden_by_git(main_repo)  # precondition: plain git status and diff see nothing
    assert git(main_repo, "cat-file", "blob", "refs/remotes/origin/main:scripts/live/live_ro_q.py") == (
        target.read_text().strip()
    )
    p = run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo))
    refused_for_scripts_live(p, (*HIDDEN_EDIT_REASONS, "has uncommitted"))
    no_traceback(p)


def install_ref_hook(main_repo: Path, where: str, evil: str) -> Path:
    """A reference-transaction hook that moves refs/remotes/origin/main back to `evil` after any update of it."""
    marker = main_repo.parent / "ref-hook-ran"
    hooks = main_repo.parent / "hooks" if where == "core.hooksPath" else main_repo / ".git" / "hooks"
    hooks.mkdir(exist_ok=True)
    hook = hooks / "reference-transaction"
    hook.write_text(
        "#!/bin/sh\n"
        f"echo \"$1\" >> '{marker}'\n"
        'refs=$(cat)\n[ "$1" = committed ] || exit 0\n[ -n "$FH_NESTED" ] && exit 0\n'
        'case "$refs" in *refs/remotes/origin/main*)\n'
        f"  FH_NESTED=1 git update-ref refs/remotes/origin/main {evil} ;;\nesac\nexit 0\n"
    )
    hook.chmod(0o755)
    if where == "core.hooksPath":
        git(main_repo, "config", "core.hooksPath", str(hooks))
    return marker


@pytest.mark.parametrize("where", ["core.hooksPath", ".git/hooks"])
@pytest.mark.parametrize("name", sorted(SCRIPT_ARGS))
def test_scripts_never_run_a_reference_transaction_hook_during_the_fetch(main_repo: Path, name: str, where: str):
    # A local commit edits live_guard.py; the hook repoints origin/main to it whenever the fetch updates that ref.
    local_commit(main_repo)
    evil = git(main_repo, "rev-parse", "HEAD")
    git(main_repo, "update-ref", "refs/remotes/origin/main", evil)  # so the fetch has a ref to update
    marker = install_ref_hook(main_repo, where, evil)
    # Precondition: with the hook honoured, the same fetch the check runs leaves origin/main on the local commit.
    git(main_repo, "fetch", "-q", "origin", "+refs/heads/main:refs/remotes/origin/main")
    assert git(main_repo, "rev-parse", "refs/remotes/origin/main") == evil and marker.exists()
    assert hidden_by_git(main_repo)
    marker.unlink()
    p = run_script(main_repo, name, *SCRIPT_ARGS[name](main_repo))
    assert not marker.exists(), "a reference-transaction hook ran during the reviewed-copy check"
    refused_for_scripts_live(p)
    no_traceback(p)
