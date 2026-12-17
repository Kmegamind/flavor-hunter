"""Re-runnable fetchers for external sources. Each writes raw files plus a manifest.json into
data/external/<source>/ (git-ignored) and reuses existing files unless asked to refresh."""

import csv
import json
from collections.abc import Callable, Iterable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from flavor_pipeline import USER_AGENT
from flavor_pipeline.fetch.http import FetchError
from flavor_pipeline.io import file_entry, read_manifest, sha256_file, utc_now, write_manifest


def count_rows(path: Path) -> int | None:
    """Rows in a raw file: list length for JSON, data lines for CSV."""
    if path.suffix == ".json":
        obj = json.loads(path.read_text(encoding="utf-8"))
        return len(obj) if isinstance(obj, list) else None
    if path.suffix == ".csv":
        with path.open(newline="", encoding="utf-8") as f:
            return max(sum(1 for _ in csv.reader(f)) - 1, 0)
    return None


def _mtime_iso(path: Path) -> str:
    return datetime.fromtimestamp(path.stat().st_mtime, UTC).replace(microsecond=0).isoformat()


def sync_source(
    folder: Path,
    *,
    source: str,
    source_url: str,
    licence: str,
    groups: Iterable[tuple[str, list[str], Callable[[], None]]],
    refresh: bool,
    offline: bool = False,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Fetch what is missing (or everything with refresh) and write the manifest.

    `groups` is a list of (group_name, file_names, fetch_fn). A group is fetched as a unit when any of its
    files is missing or refresh is set; fetch_fn must write all of its files into `folder`.
    With offline=True nothing is fetched: missing groups are listed under `groups_missing` instead.
    Returns the run summary: per-file origin (fetched / reused / adopted) and the manifest.
    """
    folder.mkdir(parents=True, exist_ok=True)
    old = read_manifest(folder) or {}
    old_files = {f["name"]: f for f in old.get("files", [])}
    entries: list[dict[str, Any]] = []
    fetched: list[str] = []
    failed: list[dict[str, str]] = []
    missing: list[str] = []
    for group, names, fetch_fn in groups:
        paths = [folder / n for n in names]
        complete = all(p.exists() for p in paths)
        if offline and not complete:
            missing.append(group)
            continue
        if (refresh and not offline) or not complete:
            try:
                fetch_fn()
            except Exception as e:  # keep going so one bad query does not lose the others
                failed.append({"group": group, "error": str(e)[:500]})
                continue
            now = utc_now()
            for p in paths:
                if not p.exists():
                    raise FileNotFoundError(f"fetcher for {source}/{group} did not write {p.name}")
                entries.append({**file_entry(p, count_rows(p)), "fetched_at": now, "origin": "fetched"})
            fetched.append(group)
            continue
        for p in paths:
            prev = old_files.get(p.name)
            digest = sha256_file(p)
            if prev and prev.get("sha256") == digest:
                entries.append({**prev, "origin": "reused"})
            else:
                # File existed before the pipeline managed it (or changed by hand): record it as found.
                entries.append({**file_entry(p, count_rows(p)), "fetched_at": _mtime_iso(p),
                                "origin": "adopted",
                                "note": "found on disk; fetched_at is the file modification time"})
    manifest = {
        "source": source,
        "source_url": source_url,
        "licence": licence,
        "user_agent": USER_AGENT,
        "manifest_written_at": utc_now(),
        "groups_fetched_this_run": fetched,
        "groups_failed_this_run": failed,
        "groups_missing_offline": missing,
        "files": entries,
        **(extra or {}),
    }
    write_manifest(folder, manifest)
    if failed:
        raise FetchError(f"{source}: {len(failed)} group(s) failed: {[f['group'] for f in failed]}; "
                         "files fetched so far are kept and the manifest lists them; re-run to resume")
    return manifest
