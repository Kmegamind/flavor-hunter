"""Run read-only queries on the live database (pre-checks and post-checks, owner authority v3).

Usage: python3 live_ro_q.py <repo> "<select ...>" ["<select ...>" ...]
Reads DATABASE_URL from <repo>/.env.live (never printed). Every query runs in a READ ONLY transaction that is rolled
back, so nothing can be written. Secrets are scrubbed from anything printed.
"""
import os
import sys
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
