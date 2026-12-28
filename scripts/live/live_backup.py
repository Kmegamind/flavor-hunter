"""Back up live tables before a live step (owner authority v3). Read-only: pg_dump of the named tables, data and schema.

Usage: python3 live_backup.py <repo> <out-dir> <label> <schema.table> [<schema.table> ...]
Reads DATABASE_URL from <repo>/.env.live (never printed). Writes <out-dir>/<label>-<UTC time>.dump (pg_dump custom
format) outside the repo and prints its path, size and the restore command. Secrets are scrubbed from anything printed.
Restore one table: pg_restore --clean --if-exists --no-owner -t <table> -d "$DATABASE_URL" <file>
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

import datetime
import subprocess
from urllib.parse import urlsplit

repo, out_dir, label, tables = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), sys.argv[3], sys.argv[4:]
assert tables, "name at least one table"
url = [l for l in open(os.path.join(repo, ".env.live")).read().splitlines() if l.startswith("DATABASE_URL=")][0]
url = url.split("=", 1)[1].strip()
p = urlsplit(url)
secrets = [s for s in (url, p.password, p.hostname, p.username) if s]


def scrub(s: str) -> str:
    for x in secrets:
        s = s.replace(x, "<hidden>")
    return s


os.makedirs(out_dir, exist_ok=True)
stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
out = os.path.join(out_dir, f"{label}-{stamp}.dump")
pg_dump = "/Applications/Postgres.app/Contents/Versions/latest/bin/pg_dump"
cmd = [pg_dump, "--format=custom", "--no-owner", "--file", out]
for t in tables:
    cmd += ["--table", t]
cmd.append(url)
proc = subprocess.run(cmd, capture_output=True, text=True)
print(scrub(proc.stdout + proc.stderr))
if proc.returncode == 0:
    print("BACKUP", out, os.path.getsize(out), "bytes")
    print("RESTORE: pg_restore --clean --if-exists --no-owner -d \"$DATABASE_URL\" " + out)
print("EXIT", proc.returncode)
