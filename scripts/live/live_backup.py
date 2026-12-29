"""Back up live tables before a live step (owner authority v3). Read-only: pg_dump of the named tables, data and schema.

Usage: python3 live_backup.py <repo> <out-dir> <label> <schema.table> [<schema.table> ...]
Reads DATABASE_URL from <repo>/.env.live (never printed). Writes <out-dir>/<label>-<UTC time>.dump (pg_dump custom
format) outside the repo and prints its path, size and the restore command. Secrets are scrubbed from anything printed.
Restore one table: pg_restore --clean --if-exists --no-owner -t <table> -d "$DATABASE_URL" <file>
"""
import os
import sys


def require_reviewed_copy() -> None:
    """Refuses unless this is the reviewed copy on main, run from the main checkout whose .env.live it reads (#353).

    Repeated in each runnable script (not only in live_guard.py), so an edited guard cannot drop it. Runs before any
    other import, before .env.live is read and before any connection is opened. .env.live exists only in the main
    checkout. Only os and sys (loaded at interpreter start) are imported first. The script's own folder is taken off
    sys.path for the rest of the run, no bytecode is written, and live_guard.py is executed from its checked source,
    so no file in scripts/live/ (untracked, ignored or a .pyc) can stand in for a module.
    """
    sys.dont_write_bytecode = True
    here = os.path.realpath(os.path.dirname(os.path.abspath(__file__)))
    sys.path[:] = [p for p in sys.path if os.path.realpath(p or ".") != here]
    import subprocess as _sp

    # #366: no replace refs, no fsmonitor and no hooks during the check, so none of them can change what git reports.
    GIT = ["git", "--no-replace-objects", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"]

    def git(cwd: str, *a: str) -> _sp.CompletedProcess:
        return _sp.run([*GIT, "-C", cwd, *a], capture_output=True, text=True)

    dirs = git(here, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir")
    lines = dirs.stdout.splitlines()
    if dirs.returncode != 0 or len(lines) != 3:
        sys.exit("REFUSED: this script is not inside a git checkout")
    top, git_dir, common_dir = (os.path.realpath(x) for x in lines)
    if git_dir != common_dir:
        sys.exit("REFUSED: run the live scripts from the main checkout, not from a worktree")
    if len(sys.argv) < 2 or os.path.realpath(sys.argv[1]) != top:
        sys.exit("REFUSED: <repo> must be the main checkout that holds this script (pass '.' from its root)")
    origins = {
        "https://github.com/Kmegamind/flavor-hunter",
        "git@github.com:Kmegamind/flavor-hunter",
        "ssh://git@github.com/Kmegamind/flavor-hunter",
    }
    url = git(top, "remote", "get-url", "origin")
    if url.returncode != 0 or url.stdout.strip().removesuffix("/").removesuffix(".git") not in origins:
        sys.exit("REFUSED: origin is not the Flavor Hunter GitHub repository")
    if git(top, "fetch", "-q", "origin", "+refs/heads/main:refs/remotes/origin/main").returncode != 0:
        sys.exit("REFUSED: could not fetch origin main to compare scripts/live/ with the reviewed version")
    if git(top, "diff", "--quiet", "refs/remotes/origin/main", "--", "scripts/live").returncode != 0:
        sys.exit("REFUSED: scripts/live/ differs from origin/main; run only the reviewed version on an up-to-date main")
    status = git(top, "status", "--porcelain", "--untracked-files=all", "--ignored", "--", "scripts/live")
    if status.returncode != 0 or status.stdout.strip():
        paths = ", ".join(ln[3:] for ln in status.stdout.splitlines()) or "git status failed"
        msg = f"has uncommitted, untracked or ignored files ({paths}); delete or restore them"
        sys.exit(f"REFUSED: scripts/live/ {msg}")
    # #366: index flags (skip-worktree, assume-unchanged) and stat settings can hide an edit from status and diff, so
    # refuse any flag and compare every file's bytes with the origin/main blob, independent of the index.
    flags = git(top, "ls-files", "-v", "--", "scripts/live")
    if flags.returncode != 0 or any(not ln.startswith("H ") for ln in flags.stdout.splitlines()):
        sys.exit(
            "REFUSED: scripts/live/ has files marked skip-worktree or assume-unchanged; run only the reviewed version"
        )
    tree = git(top, "ls-tree", "--name-only", "refs/remotes/origin/main", "scripts/live/")
    names = sorted(os.path.basename(n) for n in tree.stdout.splitlines())
    if tree.returncode != 0 or not names:
        sys.exit("REFUSED: could not list scripts/live/ on origin/main")
    present = set(os.listdir(os.path.join(top, "scripts", "live")))
    extra, missing = sorted(present - set(names)), sorted(set(names) - present)
    if extra:
        sys.exit(f"REFUSED: scripts/live/ holds files origin/main does not: {', '.join(extra)}; delete them")
    if missing:
        sys.exit(f"REFUSED: scripts/live/ lacks files origin/main has: {', '.join(missing)}; check out main")
    for name in names:
        ref = f"refs/remotes/origin/main:scripts/live/{name}"
        cmd = [*GIT, "-C", top, "cat-file", "blob", ref]
        blob = _sp.run(cmd, capture_output=True, check=False)
        with open(os.path.join(top, "scripts", "live", name), "rb") as fh:
            same = blob.returncode == 0 and blob.stdout == fh.read()
        if not same:
            sys.exit(f"REFUSED: scripts/live/{name} does not match origin/main; run only the reviewed version")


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
