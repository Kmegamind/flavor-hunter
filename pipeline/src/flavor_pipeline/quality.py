"""Data-quality report: rows in/out per step, rows dropped and why, duplicates found.

One report per run, written as JSON (machine-readable) and Markdown (the "before -> after" evidence for
docs/build-log.md).
"""

from collections import Counter
from dataclasses import asdict, dataclass, field
from typing import Any


@dataclass
class Step:
    source: str
    step: str
    rows_in: int
    rows_out: int
    dropped: dict[str, int] = field(default_factory=dict)  # reason -> rows dropped for that reason
    notes: dict[str, Any] = field(default_factory=dict)

    @property
    def n_dropped(self) -> int:
        return sum(self.dropped.values())


@dataclass
class Duplicate:
    source: str
    kind: str
    groups: int  # number of keys shared by 2+ rows
    rows: int  # rows involved in those groups
    action: str  # what the pipeline did (e.g. "kept, flagged for review")
    examples: list[Any] = field(default_factory=list)


def find_duplicates(keys: list[str], *, source: str, kind: str, action: str, n_examples: int = 10,
                    labels: list[str] | None = None) -> Duplicate:
    """Group equal non-empty keys. `labels` (same length as keys) gives readable examples."""
    cnt = Counter(k for k in keys if k)
    dup_keys = [k for k, n in cnt.items() if n > 1]
    examples: list[Any] = []
    if labels is not None:
        by_key: dict[str, list[str]] = {}
        for k, lab in zip(keys, labels, strict=True):
            if k in cnt and cnt[k] > 1:
                by_key.setdefault(k, []).append(lab)
        examples = [by_key[k] for k in sorted(dup_keys)[:n_examples]]
    else:
        examples = sorted(dup_keys)[:n_examples]
    return Duplicate(source=source, kind=kind, groups=len(dup_keys), rows=sum(cnt[k] for k in dup_keys),
                     action=action, examples=examples)


@dataclass
class QualityReport:
    run_id: str
    started_at: str
    steps: list[Step] = field(default_factory=list)
    duplicates: list[Duplicate] = field(default_factory=list)
    inputs: dict[str, Any] = field(default_factory=dict)
    outputs: dict[str, int] = field(default_factory=dict)  # file -> rows
    # source country labels left unmapped on purpose (contested or ambiguous): {source, raw_label, rows}
    unmapped_places: list[dict[str, Any]] = field(default_factory=list)
    # fetch groups that failed this run: {source, group, error, fallback: "previous_file" | "none"}
    fetch_failures: list[dict[str, Any]] = field(default_factory=list)
    finished_at: str | None = None

    @property
    def incomplete_sources(self) -> list[str]:
        """Sources with a failed group and no previous file: their staging is missing that group's data."""
        return sorted({f["source"] for f in self.fetch_failures if f["fallback"] == "none"})

    def add(self, *items: Step | Duplicate) -> None:
        for it in items:
            (self.steps if isinstance(it, Step) else self.duplicates).append(it)

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        for s, sd in zip(self.steps, d["steps"], strict=True):
            sd["n_dropped"] = s.n_dropped
        return d

    def to_markdown(self) -> str:
        out = [f"# Data-quality report · run {self.run_id}", "",
               f"Started {self.started_at} · finished {self.finished_at}", "", "## Inputs", ""]
        for name, meta in self.inputs.items():
            out.append(f"- **{name}**: {_fmt_input(meta)}")
        if self.fetch_failures:
            out += ["", "## Fetch failures", "",
                    "previous_file: the last good file was staged instead (see its manifest entry). "
                    "none: no file to fall back to, so this group's data is missing from staging.", "",
                    "| Source | Group | Fallback | Error |", "|---|---|---|---|"]
            out += [f"| {f['source']} | {f['group']} | {f['fallback']} | {_short(f['error'], 160)} |"
                    for f in self.fetch_failures]
        out += ["", "## Steps (rows in → out)", "",
                "| Source | Step | In | Out | Dropped | Why dropped |", "|---|---|---:|---:|---:|---|"]
        for s in self.steps:
            why = "; ".join(f"{k}: {v:,}" for k, v in sorted(s.dropped.items(), key=lambda kv: -kv[1]))
            out.append(f"| {s.source} | {s.step} | {s.rows_in:,} | {s.rows_out:,} | {s.n_dropped:,} | {why} |")
        out += ["", "## Duplicates found", "",
                "| Source | Kind | Groups | Rows | Action | Examples |", "|---|---|---:|---:|---|---|"]
        for d in self.duplicates:
            ex = "; ".join(" = ".join(e) if isinstance(e, list) else str(e) for e in d.examples[:5])
            out.append(f"| {d.source} | {d.kind} | {d.groups:,} | {d.rows:,} | {d.action} | {ex} |")
        out += ["", "## Step notes", ""]
        for s in self.steps:
            if s.notes:
                out.append(f"- **{s.source} / {s.step}**: " + "; ".join(f"{k} = {_short(v)}"
                                                                         for k, v in s.notes.items()))
        out += ["", "## Unmapped place labels", "",
                "Contested or ambiguous country labels, left unmapped on purpose (no place, not counted).", "",
                "| Source | Label | Rows |", "|---|---|---:|"]
        out += [f"| {u['source']} | {u['raw_label']} | {u['rows']:,} |" for u in self.unmapped_places]
        out += ["", "## Outputs", "", "| File | Rows |", "|---|---:|"]
        out += [f"| {k} | {v:,} |" for k, v in self.outputs.items()]
        return "\n".join(out) + "\n"


def _fmt_input(meta: Any) -> str:
    if isinstance(meta, dict):
        return ", ".join(f"{k}={_short(v)}" for k, v in meta.items())
    return _short(meta)


def _short(v: Any, limit: int = 300) -> str:
    s = str(v)
    return s if len(s) <= limit else s[: limit - 1] + "…"
