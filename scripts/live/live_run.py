"""Usage: python3 live_run.py <repo> <worktree> <log> --backup <label>. Run `flavor-pipeline all --skip-fetch` against the live database from .env.live, scrubbing secrets from the log."""
import os
import subprocess
import sys
from urllib.parse import urlsplit



from live_guard import require_recent_backup, require_reviewed_head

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
