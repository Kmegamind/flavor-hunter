"""Resolve an append-only rebase conflict by keeping both sides (main's lines first, then the PR's).

Usage, from the repo root during a stopped rebase:  python3 .claude/skills/rebase-pr/keep_both.py <file>...

It only acts when ALL of these hold, and otherwise exits non-zero and leaves the file untouched:
  - the file is on APPEND_ONLY below;
  - the file is in conflict, with a common ancestor (not add/add);
  - every conflict hunk is a pure insertion: both sides added lines at the same spot and neither changed or
    removed an existing line (the ancestor part of each hunk is empty);
  - for code files (not .md), the union has the same net bracket depth as the ancestor. Git leaves a context
    line that both sides share (such as a closing `  },`) outside the conflict, so a union that loses it
    would not compile (#165).
Then it writes the union of both sides and stages the file. Standard library only (Python 3.9+).
"""

import os
import subprocess
import sys

APPEND_ONLY = {
    "apps/web/tests/db/helpers.ts",
    ".env.example",
    "docs/build-log.md",
    "docs/decisions.md",
    "docs/known-issues.md",
}


def git(*args, check=True):
    return subprocess.run(["git", *args], capture_output=True, check=check)


def stages(path):
    """Index stages of a conflicted path: {1: base, 2: ours, 3: theirs} -> blob sha."""
    out = git("ls-files", "-u", "--", path).stdout.decode()
    result = {}
    for line in out.splitlines():
        meta, _ = line.split("\t", 1)
        _, sha, stage = meta.split()
        result[int(stage)] = sha
    return result


def blob_file(sha):
    return git("unpack-file", sha).stdout.decode().strip()


def merge_file(flag, ours, base, theirs):
    # Exit code = number of conflicts; not an error.
    result = subprocess.run(["git", "merge-file", "-p", flag, ours, base, theirs], check=False, capture_output=True)
    if result.returncode < 0 or result.returncode > 127:
        raise RuntimeError(result.stderr.decode())
    return result.stdout


def only_insertions(diff3_text):
    """True when every conflict hunk has an empty ancestor section."""
    in_base = False
    for line in diff3_text.decode(errors="replace").splitlines():
        if line.startswith("|||||||"):
            in_base = True
        elif line.startswith("======="):
            in_base = False
        elif in_base:
            return False
    return True


def bracket_depth(text):
    """Net open-minus-close count for each bracket pair, as a tuple."""
    return tuple(text.count(o) - text.count(c) for o, c in ("()", "[]", "{}"))


def resolve(path):
    if path not in APPEND_ONLY:
        return f"{path}: not on the append-only list; resolve it by hand or ask the owner"
    found = stages(path)
    if not found:
        return f"{path}: not in conflict"
    if set(found) != {1, 2, 3}:
        return f"{path}: added or deleted on one side (stages {sorted(found)}); not append-only"

    files = {n: blob_file(sha) for n, sha in found.items()}
    try:
        diff3 = merge_file("--diff3", files[2], files[1], files[3])
        if not only_insertions(diff3):
            return f"{path}: not append-only (a hunk changes or removes existing lines); resolve it by hand"
        merged = merge_file("--union", files[2], files[1], files[3])
        if not path.endswith(".md"):
            with open(files[1], errors="replace") as f:
                base_depth = bracket_depth(f.read())
            if bracket_depth(merged.decode(errors="replace")) != base_depth:
                return (
                    f"{path}: the merged file would have unbalanced brackets (git left a line both sides share, "
                    "such as a closing `},`, outside the conflict); resolve it by hand"
                )
    finally:
        for name in files.values():
            os.remove(name)

    with open(path, "wb") as f:
        f.write(merged)
    git("add", "--", path)
    return None


def main(paths):
    if not paths:
        print(__doc__, file=sys.stderr)
        return 2
    failed = False
    for path in paths:
        error = resolve(path)
        if error:
            print(f"keep_both: {error}", file=sys.stderr)
            failed = True
        else:
            print(f"keep_both: {path}: kept both sides and staged it")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
