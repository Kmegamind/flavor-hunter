"""Back up live tables before a live step (owner authority v3). Read-only: pg_dump of the named tables, data and schema.

Usage: python3 live_backup.py <repo> <out-dir> <label> <schema.table> [<schema.table> ...]
Reads DATABASE_URL from <repo>/.env.live (never printed). Writes <out-dir>/<label>-<UTC time>.dump (pg_dump custom
format) outside the repo and prints its path, size and the restore command. Secrets are scrubbed from anything printed.
Restore one table: pg_restore --clean --if-exists --no-owner -t <table> -d "$DATABASE_URL" <file>
"""
import datetime
import os
import subprocess
import sys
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
