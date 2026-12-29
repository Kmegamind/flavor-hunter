"""Usage: python3 live_run.py <repo> <worktree> <log> --backup <label>. Run `flavor-pipeline all --skip-fetch` against the live database from .env.live, scrubbing secrets from the log."""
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


def load_live_guard() -> dict:
    """live_guard.py executed from its source (checked above), never from a cached .pyc or via sys.path."""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "live_guard.py")
    with open(path) as f:
        code = compile(f.read(), path, "exec")
    ns = {"__name__": "live_guard", "__file__": path}
    exec(code, ns)
    return ns


require_reviewed_copy()

import subprocess
from urllib.parse import urlsplit

_guard = load_live_guard()
require_recent_backup, require_reviewed_head = _guard["require_recent_backup"], _guard["require_reviewed_head"]

repo = os.path.abspath(sys.argv[1])
repo_args = require_recent_backup(repo, sys.argv[2:])
worktree, log = os.path.abspath(repo_args[0]), os.path.abspath(repo_args[1])
require_reviewed_head(worktree)
url = [l for l in open(os.path.join(repo, ".env.live")).read().splitlines() if l.startswith("DATABASE_URL=")][0]
url = url.split("=", 1)[1].strip()
p = urlsplit(url)
secrets = [url, p.password, p.hostname, p.username]

env = dict(os.environ, DATABASE_URL=url)
cmd = ["uv", "run", "--project", "pipeline", "flavor-pipeline", "all", "--offline", "--skip-fetch",
       "--external-dir", os.path.join(repo, "data", "external")]
with open(log, "w") as out:
    proc = subprocess.Popen(cmd, cwd=worktree, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    for line in proc.stdout:
        for s in secrets:
            if s:
                line = line.replace(s, "<hidden>")
        out.write(line)
        out.flush()
    code = proc.wait()
    out.write(f"\nEXIT {code}\n")
sys.exit(code)
