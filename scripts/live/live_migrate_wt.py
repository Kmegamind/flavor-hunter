"""Apply pending migrations from a PR worktree to the live database (owner authority v3).

Usage: python3 live_migrate_wt.py <repo> <checkout> --backup <label>  (refuses without a backup <label>-*.dump < 2 h old)
Same as live_migrate_from.py, except it reads DATABASE_URL from <repo>/.env.live (like live_ro.py and live_run.py),
so the env file is never named on a command line. Runs `flavor-pipeline migrate` in <checkout> and prints the output
with the URL, host, user and password replaced by <hidden>.
"""
import os
import subprocess
import sys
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
