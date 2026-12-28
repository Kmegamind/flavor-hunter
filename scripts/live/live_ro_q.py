"""Run read-only queries on the live database (pre-checks and post-checks, owner authority v3).

Usage: python3 live_ro_q.py <repo> "<select ...>" ["<select ...>" ...]
Reads DATABASE_URL from <repo>/.env.live (never printed). Every query runs in a READ ONLY transaction that is rolled
back, so nothing can be written. Secrets are scrubbed from anything printed.
"""
import os
import sys


def require_reviewed_copy() -> None:
    """Refuses unless this script runs from the main checkout and scripts/live/ there equals origin/main (#353).

    Kept in each runnable script (not only in live_guard.py), so an edited guard cannot drop it. Runs before any
    other import, before .env.live is read and before any connection is opened; .env.live exists only in the main
    checkout. Only os and sys (loaded at interpreter start) are imported before it, and the script's own folder is
    left off sys.path until the check passes, so an untracked file in scripts/live/ cannot shadow a module first.
    """
    here = os.path.dirname(os.path.abspath(__file__))
    saved = sys.path[:]
    sys.path[:] = [p for p in sys.path if os.path.realpath(p or ".") != os.path.realpath(here)]
    import subprocess as _sp

    def git(cwd: str, *a: str) -> _sp.CompletedProcess:
        return _sp.run(["git", "-C", cwd, *a], capture_output=True, text=True)

    dirs = git(here, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir")
    lines = dirs.stdout.splitlines()
    if dirs.returncode != 0 or len(lines) != 3:
        sys.exit("REFUSED: this script is not inside a git checkout")
    top, git_dir, common_dir = (os.path.realpath(x) for x in lines)
    if git_dir != common_dir:
        sys.exit("REFUSED: run the live scripts from the main checkout, not from a worktree")
    if git(top, "fetch", "-q", "origin", "main").returncode != 0:
        sys.exit("REFUSED: could not fetch origin main to compare scripts/live/ with the reviewed version")
    if git(top, "diff", "--quiet", "origin/main", "--", "scripts/live").returncode != 0:
        sys.exit("REFUSED: scripts/live/ differs from origin/main; run only the reviewed version on an up-to-date main")
    if git(top, "status", "--porcelain", "--untracked-files=all", "--", "scripts/live").stdout.strip():
        sys.exit("REFUSED: scripts/live/ has uncommitted or untracked files; run only the reviewed version")
    sys.path[:] = saved


require_reviewed_copy()

from urllib.parse import urlsplit

import psycopg

repo, queries = os.path.abspath(sys.argv[1]), sys.argv[2:]
url = [l for l in open(os.path.join(repo, ".env.live")).read().splitlines() if l.startswith("DATABASE_URL=")][0]
url = url.split("=", 1)[1].strip()
p = urlsplit(url)
secrets = [s for s in (url, p.password, p.hostname, p.username) if s]


def scrub(s: str) -> str:
    for x in secrets:
        s = s.replace(x, "<hidden>")
    return s


for q in queries:
    if ";" in q.strip().rstrip(";"):
        sys.exit("REFUSED: one statement per query argument; no ';' inside a query")
try:
    with psycopg.connect(url, options="-c default_transaction_read_only=on") as conn:
        for q in queries:
            with conn.transaction(force_rollback=True):
                conn.execute("set transaction read only")
                rows = conn.execute(q).fetchall()
                print("--", q)
                for r in rows:
                    print("  ", r)
except Exception as e:  # noqa: BLE001
    print("ERROR", scrub(str(e)))
    sys.exit(1)
