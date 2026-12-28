"""Apply pending migrations from a PR worktree to the live database (owner authority v3).

Usage: python3 live_migrate_wt.py <repo> <checkout> --backup <label>  (refuses without a backup <label>-*.dump < 2 h old)
Same as live_migrate_from.py, except it reads DATABASE_URL from <repo>/.env.live (like live_ro.py and live_run.py),
so the env file is never named on a command line. Runs `flavor-pipeline migrate` in <checkout> and prints the output
with the URL, host, user and password replaced by <hidden>.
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

import subprocess
from urllib.parse import urlsplit

from live_guard import require_recent_backup, require_reviewed_head

repo = os.path.abspath(sys.argv[1])
repo_args = require_recent_backup(repo, sys.argv[2:])
checkout = os.path.abspath(repo_args[0])
require_reviewed_head(checkout)
url = [l for l in open(os.path.join(repo, ".env.live")).read().splitlines() if l.startswith("DATABASE_URL=")][0]
url = url.split("=", 1)[1].strip()
p = urlsplit(url)
secrets = [s for s in (url, p.password, p.hostname, p.username) if s]
proc = subprocess.run(["uv", "run", "--project", "pipeline", "flavor-pipeline", "migrate"], cwd=checkout,
                      env=dict(os.environ, DATABASE_URL=url), capture_output=True, text=True)
out = proc.stdout + proc.stderr
for s in secrets:
    out = out.replace(s, "<hidden>")
print(out)
print("EXIT", proc.returncode)
