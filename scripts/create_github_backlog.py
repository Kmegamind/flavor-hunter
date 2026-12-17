#!/usr/bin/env python3
"""Create GitHub labels, milestones and issues from docs/sprints/backlog.yaml.

Idempotent: labels and milestones that exist are left alone, and an issue is skipped when an issue with the
same title (or the same `<!-- backlog-id: B-NNN -->` marker) already exists, open or closed. After creating,
a second pass rewrites the backlog ids (B-NNN) in every backlog issue body as real issue numbers (#N), leaving
the marker comment in place so later runs can still match.

Dry run is the default: GitHub is only read (`gh label list`, `gh api .../milestones`, `gh issue list`) and the
planned actions are printed. Nothing is written without --apply.

Needs Python 3.12, the GitHub CLI (`gh auth status` must pass) and PyYAML, supplied by uv:

    uv run --no-project --with pyyaml python scripts/create_github_backlog.py             # dry run
    uv run --no-project --with pyyaml python scripts/create_github_backlog.py --offline   # dry run, no network
    uv run --no-project --with pyyaml python scripts/create_github_backlog.py --apply     # write to GitHub
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path

try:
    import yaml
except ImportError:  # pragma: no cover
    sys.exit("PyYAML is missing. Run: uv run --no-project --with pyyaml python scripts/create_github_backlog.py")

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_BACKLOG = REPO_ROOT / "docs/sprints/backlog.yaml"
ID_RE = re.compile(r"\bB-\d{3}\b")
MARKER_RE = re.compile(r"<!-- backlog-id: (B-\d{3}) -->")
AREAS = {"area:data", "area:model", "area:web", "area:docs"}
TYPES = {"type:feature", "type:chore", "type:test", "type:research"}
SIZES = {"S", "M", "L"}


# ---------------------------------------------------------------- loading and validation
def load_backlog(path: Path) -> dict:
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    problems = validate(data)
    if problems:
        sys.exit("backlog.yaml is invalid:\n  " + "\n  ".join(problems))
    return data


def validate(data: dict) -> list[str]:
    problems: list[str] = []
    label_names = {lab["name"] for lab in data["labels"]}
    milestone_titles = {m["title"] for m in data["milestones"]}
    ids = [it["id"] for it in data["issues"]]
    titles = [it["title"] for it in data["issues"]]
    if len(set(ids)) != len(ids):
        problems.append("duplicate ids")
    if len(set(titles)) != len(titles):
        problems.append("duplicate titles (titles are the idempotency key)")
    known = set(ids)
    for it in data["issues"]:
        where = it["id"]
        labels = set(it["labels"])
        if len(labels & AREAS) != 1:
            problems.append(f"{where}: needs exactly one area label")
        if len(labels & TYPES) != 1:
            problems.append(f"{where}: needs exactly one type label")
        if labels - label_names:
            problems.append(f"{where}: undefined labels {sorted(labels - label_names)}")
        if it["milestone"] not in milestone_titles:
            problems.append(f"{where}: unknown milestone {it['milestone']!r}")
        if it["size"] not in SIZES:
            problems.append(f"{where}: size must be S, M or L")
        for dep in it["depends_on"] or []:
            if dep not in known:
                problems.append(f"{where}: depends on unknown {dep}")
        if f"<!-- backlog-id: {where} -->" not in it["body"]:
            problems.append(f"{where}: body lacks its backlog-id marker")
    return problems


# ---------------------------------------------------------------- gh wrapper
@dataclass
class GH:
    repo: str
    apply: bool
    offline: bool
    sleep: float
    writes: list[str] = field(default_factory=list)

    def run(self, args: list[str], stdin: str | None = None, write: bool = False) -> str:
        if write and not self.apply:
            raise RuntimeError("write attempted in dry run")  # guarded by callers; defensive
        if self.offline:
            raise RuntimeError("network call attempted in offline mode")
        proc = subprocess.run(["gh", *args], check=False, input=stdin, capture_output=True, text=True)
        if proc.returncode != 0:
            raise SystemExit(f"gh {' '.join(args[:3])} … failed:\n{proc.stderr.strip()}")
        if write:
            self.writes.append(" ".join(args[:2]))
            time.sleep(self.sleep)  # stay under GitHub's secondary rate limit for content creation
        return proc.stdout

    # reads
    def labels(self) -> set[str]:
        out = self.run(["label", "list", "--repo", self.repo, "--limit", "1000", "--json", "name"])
        return {row["name"] for row in json.loads(out)}

    def milestones(self) -> dict[str, int]:
        out = self.run(
            [
                "api",
                "--paginate",
                f"repos/{self.repo}/milestones?state=all&per_page=100",
                "--jq",
                ".[] | [.title, .number] | @json",
            ]
        )
        return {t: n for t, n in (json.loads(line) for line in out.splitlines() if line.strip())}

    def issues(self) -> list[dict]:
        out = self.run(
            ["issue", "list", "--repo", self.repo, "--state", "all", "--limit", "5000", "--json", "number,title,body"]
        )
        return json.loads(out)

    def highest_number(self) -> int:
        """Highest issue or pull-request number (they share one sequence); used only to preview numbers."""
        out = self.run(
            [
                "api",
                f"repos/{self.repo}/issues?state=all&per_page=1&sort=created&direction=desc",
                "--jq",
                ".[0].number // 0",
            ]
        )
        return int(out.strip() or 0)

    # writes
    def create_label(self, lab: dict) -> None:
        self.run(
            [
                "label",
                "create",
                lab["name"],
                "--repo",
                self.repo,
                "--color",
                lab["color"],
                "--description",
                lab["description"],
            ],
            write=True,
        )

    def create_milestone(self, m: dict) -> None:
        args = [
            "api",
            "-X",
            "POST",
            f"repos/{self.repo}/milestones",
            "-f",
            f"title={m['title']}",
            "-f",
            f"description={m['description']}",
        ]
        if m.get("due_on"):
            args += ["-f", f"due_on={m['due_on']}"]
        self.run(args, write=True)

    def create_issue(self, it: dict) -> int:
        args = [
            "issue",
            "create",
            "--repo",
            self.repo,
            "--title",
            it["title"],
            "--body-file",
            "-",
            "--milestone",
            it["milestone"],
        ]
        for lab in it["labels"]:
            args += ["--label", lab]
        url = self.run(args, stdin=it["body"], write=True).strip().splitlines()[-1]
        return int(url.rstrip("/").rsplit("/", 1)[-1])

    def edit_body(self, number: int, body: str) -> None:
        self.run(["issue", "edit", str(number), "--repo", self.repo, "--body-file", "-"], stdin=body, write=True)


def resolve_repo(explicit: str | None, offline: bool) -> str:
    if explicit:
        return explicit
    if offline:
        return "OWNER/REPO (offline)"
    proc = subprocess.run(
        ["gh", "repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"],
        check=False,
        capture_output=True,
        text=True,
        cwd=REPO_ROOT,
    )
    if proc.returncode != 0:
        sys.exit(f"Could not detect the repository; pass --repo OWNER/NAME.\n{proc.stderr.strip()}")
    return proc.stdout.strip()


# ---------------------------------------------------------------- body rewriting
def rewrite_ids(body: str, numbers: dict[str, int]) -> str:
    """Replace B-NNN with #N everywhere except the backlog-id marker line."""
    lines = []
    for line in body.splitlines():
        if MARKER_RE.search(line):
            lines.append(line)
        else:
            lines.append(ID_RE.sub(lambda m: f"#{numbers[m.group(0)]}" if m.group(0) in numbers else m.group(0), line))
    return "\n".join(lines)


# ---------------------------------------------------------------- main
def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", default=True, help="print planned actions (default)")
    mode.add_argument("--apply", action="store_true", help="create labels, milestones and issues on GitHub")
    ap.add_argument("--offline", action="store_true", help="dry run without any gh call (assume an empty repo)")
    ap.add_argument("--repo", help="OWNER/NAME (default: the repo of the current checkout)")
    ap.add_argument("--backlog", type=Path, default=DEFAULT_BACKLOG)
    ap.add_argument("--sleep", type=float, default=1.0, help="seconds between write calls (default 1.0)")
    ap.add_argument("--verbose", action="store_true", help="dry run: print every planned body rewrite")
    args = ap.parse_args()
    if args.apply and args.offline:
        ap.error("--apply cannot be combined with --offline")

    data = load_backlog(args.backlog)
    repo = resolve_repo(args.repo, args.offline)
    gh = GH(repo=repo, apply=args.apply, offline=args.offline, sleep=args.sleep)
    tag = "APPLY" if args.apply else "DRY RUN"
    issues = data["issues"]
    print(
        f"[{tag}] repo {repo} · backlog {args.backlog.relative_to(REPO_ROOT) if args.backlog.is_relative_to(REPO_ROOT) else args.backlog}"
        f" · {len(data['labels'])} labels, {len(data['milestones'])} milestones, {len(issues)} issues"
    )

    # 1. labels
    have_labels = set() if args.offline else gh.labels()
    new_labels = [lab for lab in data["labels"] if lab["name"] not in have_labels]
    print(f"\nLabels: {len(data['labels']) - len(new_labels)} exist, {len(new_labels)} to create")
    for lab in new_labels:
        print(f"  + label {lab['name']} (#{lab['color']})")
        if args.apply:
            gh.create_label(lab)

    # 2. milestones
    have_ms = {} if args.offline else gh.milestones()
    new_ms = [m for m in data["milestones"] if m["title"] not in have_ms]
    print(f"\nMilestones: {len(data['milestones']) - len(new_ms)} exist, {len(new_ms)} to create")
    for m in new_ms:
        print(f"  + milestone {m['title']} (due {m.get('due_on') or 'none'})")
        if args.apply:
            gh.create_milestone(m)

    # 3. issues
    existing = [] if args.offline else gh.issues()
    by_title = {row["title"]: row for row in existing}
    by_marker = {}
    for row in existing:
        m = MARKER_RE.search(row.get("body") or "")
        if m:
            by_marker[m.group(1)] = row
    numbers: dict[str, int] = {}
    current_body: dict[str, str] = {}
    to_create = []
    for it in issues:
        row = by_title.get(it["title"]) or by_marker.get(it["id"])
        if row:
            numbers[it["id"]] = row["number"]
            current_body[it["id"]] = row.get("body") or ""
        else:
            to_create.append(it)
    print(f"\nIssues: {len(issues) - len(to_create)} exist (skipped), {len(to_create)} to create")
    per_ms: dict[str, int] = {}
    for it in to_create:
        per_ms[it["milestone"]] = per_ms.get(it["milestone"], 0) + 1
    for ms, n in per_ms.items():
        print(f"  {ms}: {n}")
    for it in to_create:
        flags = " [owner]" if it.get("owner_input") else ""
        print(f"  + {it['id']} [{it['size']}] {it['title']} · {it['milestone']} · {', '.join(it['labels'])}{flags}")
        if args.apply:
            numbers[it["id"]] = gh.create_issue(it)
            current_body[it["id"]] = it["body"]
            print(f"      created #{numbers[it['id']]}")

    # 4. rewrite B-ids as #numbers
    if not args.apply:
        # Simulate numbers so the rewrite can be previewed: existing numbers are real, new ones are placeholders.
        nxt = (0 if args.offline else gh.highest_number()) + 1
        for it in to_create:
            numbers[it["id"]] = nxt
            current_body[it["id"]] = it["body"]
            nxt += 1
    edits = 0
    for it in issues:
        new_body = rewrite_ids(it["body"], numbers)
        if new_body.strip() == current_body[it["id"]].strip():
            continue
        edits += 1
        deps = ", ".join(f"{d} → #{numbers[d]}" for d in it["depends_on"] or []) or "no dependencies"
        if args.apply:
            gh.edit_body(numbers[it["id"]], new_body)
        elif args.verbose:
            print(f"  ~ #{numbers[it['id']]} ({it['id']}): {deps}")
    note = "" if args.apply else " (numbers for new issues are predicted, assuming creation in backlog order)"
    print(f"\nBody rewrites: {edits} issue bodies get B-ids replaced by #numbers{note}")
    sample = next((it for it in issues if it["depends_on"]), None)
    if sample and not args.apply:
        line = next(l for l in rewrite_ids(sample["body"], numbers).splitlines() if l.startswith("Depends on:"))
        print(f"  e.g. {sample['id']}: {line}")

    if args.apply:
        print(f"\nDone: {len(gh.writes)} write calls.")
    else:
        print("\nDry run only: nothing was written. Re-run with --apply to create.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
