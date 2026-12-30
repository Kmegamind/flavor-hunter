"""Guards shared by live_migrate_wt.py and live_run.py (owner decision 2026-12-27; coordinator review).

A live step runs without an approval prompt only when:
- a backup <label>-*.dump of this PR, not empty, less than 2 hours old, is in ../live-backups (require_recent_backup);
- the PR worktree is clean under supabase/, pipeline/ and data/ (no uncommitted or untracked files), its HEAD is
  pushed, contains current origin/main (#389), and is the head commit of an open pull request whose required checks
  are all green (require_reviewed_head).
Any failure exits with "REFUSED: ..." before the live database is touched.
"""
import glob
import json
import os
import subprocess
import sys
import time

REQUIRED_CHECKS = (
    "web (lint, unit, build, e2e)",
    "pipeline (ruff, pytest, migrate, load + dbt build on fixtures and on the seed catalog)",
    "secrets (gitleaks over full git history)",
    "docs (English-only check)",
)


def refuse(msg: str) -> None:
    sys.exit(f"REFUSED: {msg}")


def require_recent_backup(repo: str, args: list) -> list:
    """Takes --backup <label> out of args; refuses unless a matching recent backup exists."""
    if "--backup" not in args or args.index("--backup") + 1 >= len(args):
        refuse("pass --backup <label> (the label given to live_backup.py for this PR)")
    i = args.index("--backup")
    label, rest = args[i + 1], args[:i] + args[i + 2:]
    found = [f for f in glob.glob(os.path.join(os.path.dirname(repo), "live-backups", f"{label}-*.dump"))
             if time.time() - os.path.getmtime(f) < 2 * 3600 and os.path.getsize(f) > 0]
    if not found:
        refuse(f"no backup '{label}-*.dump' from the last 2 hours in ../live-backups; run live_backup.py first")
    print("backup ok:", os.path.basename(max(found, key=os.path.getmtime)))
    return rest


def _git(wt: str, *a: str) -> str:
    return subprocess.run(["git", "-C", wt, *a], capture_output=True, text=True, check=True).stdout.strip()


def require_reviewed_head(worktree: str) -> None:
    """Refuses unless the worktree is clean, pushed, and the head of an open PR with all required checks green."""
    if not os.path.isdir(worktree):
        refuse(f"worktree {worktree} does not exist")
    dirty = _git(worktree, "status", "--porcelain", "--untracked-files=all", "--", "supabase", "pipeline", "data")
    if dirty:
        refuse("worktree has uncommitted or untracked files under supabase/, pipeline/ or data/:\n" + dirty)
    head = _git(worktree, "rev-parse", "HEAD")
    branch = _git(worktree, "rev-parse", "--abbrev-ref", "HEAD")
    fetched = subprocess.run(["git", "-C", worktree, "fetch", "-q", "origin", branch], capture_output=True, text=True)
    if fetched.returncode != 0:
        refuse(f"branch {branch} is not on origin; push it and open a pull request first")
    if _git(worktree, "rev-parse", f"origin/{branch}") != head:
        refuse(f"HEAD {head[:7]} of {branch} is not what origin/{branch} points to; push it first")
    # #389: a branch cut before another pipeline PR merged would run older pipeline code on live.
    main = subprocess.run(["git", "-C", worktree, "fetch", "-q", "origin", "+refs/heads/main:refs/remotes/origin/main"],
                          capture_output=True, text=True)
    if main.returncode != 0:
        refuse("could not fetch origin main to check that the PR contains it")
    inside = subprocess.run(["git", "-C", worktree, "merge-base", "--is-ancestor", "refs/remotes/origin/main", head],
                            capture_output=True, text=True)
    if inside.returncode != 0:
        refuse(f"{branch} at {head[:7]} does not contain origin/main; merge main, push, wait for green CI and redo the "
               "dry run (docs/process/live-dry-run.md)")
    out = subprocess.run(["gh", "pr", "list", "--state", "open", "--head", branch, "--json",
                          "number,headRefOid,statusCheckRollup"], cwd=worktree, capture_output=True, text=True)
    if out.returncode != 0:
        refuse("could not read the pull request with gh: " + out.stderr.strip())
    prs = [p for p in json.loads(out.stdout or "[]") if p["headRefOid"] == head]
    if len(prs) != 1:
        refuse(f"{branch} at {head[:7]} is not the head of exactly one open pull request")
    pr = prs[0]
    state = {(c.get("name") or c.get("context")): (c.get("conclusion") or c.get("state")) for c in pr["statusCheckRollup"]}
    bad = [f"{c}: {state.get(c, 'missing')}" for c in REQUIRED_CHECKS if state.get(c) != "SUCCESS"]
    if bad:
        refuse(f"PR #{pr['number']} required checks are not all green: " + "; ".join(bad))
    print(f"PR ok: #{pr['number']} at {head[:7]}, required checks green")
