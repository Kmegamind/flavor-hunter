"""Re-runnable fetchers for external sources. Each writes raw files plus a manifest.json into
data/external/<source>/ (git-ignored) and reuses existing files unless asked to refresh."""

import csv
import json
import logging
from collections.abc import Callable, Iterable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from flavor_pipeline import USER_AGENT
from flavor_pipeline.io import file_entry, read_manifest, sha256_file, utc_now, write_manifest

log = logging.getLogger(__name__)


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

    A failing group never raises: it is listed under `groups_failed_this_run` with `fallback`
    "previous_file" (its old files stay on disk and keep their manifest entry and provenance, marked
    `refresh_failed_at`) or "none" (nothing on disk; the caller decides whether that is fatal).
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
                failed.append({"group": group, "error": str(e)[:500],
                               "fallback": "previous_file" if complete else "none"})
                log.warning("%s/%s failed (%s); %s", source, group, str(e)[:200],
                            "previous file kept" if complete else "no previous file")
                if complete:  # fall back to what is on disk, keeping where it came from
                    entries.extend(_previous_entry(p, old_files.get(p.name), failed_at=utc_now())
                                   for p in paths)
                continue
            now = utc_now()
            for p in paths:
                if not p.exists():
                    raise FileNotFoundError(f"fetcher for {source}/{group} did not write {p.name}")
                entries.append({**file_entry(p, count_rows(p)), "fetched_at": now, "origin": "fetched"})
            fetched.append(group)
            continue
        entries.extend(_previous_entry(p, old_files.get(p.name)) for p in paths)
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
    return manifest


def _previous_entry(p: Path, prev: dict[str, Any] | None, *, failed_at: str | None = None) -> dict[str, Any]:
    """Manifest entry for a file already on disk that was not (successfully) fetched this run.

    Same bytes as the last manifest says -> keep that entry and its provenance (`fetched_at`, origin
    `fetched`/`adopted`): marked `reused`, or left as it was plus `refresh_failed_at` when a refresh failed.
    Unknown or changed by hand -> recorded as `adopted` with the file modification time.
    """
    if prev and prev.get("sha256") == sha256_file(p):
        if failed_at:
            return {**prev, "refresh_failed_at": failed_at}
        entry = {**prev, "origin": "reused"}
        entry.pop("refresh_failed_at", None)
        return entry
    entry = {**file_entry(p, count_rows(p)), "fetched_at": _mtime_iso(p), "origin": "adopted",
             "note": "found on disk; fetched_at is the file modification time"}
    return {**entry, "refresh_failed_at": failed_at} if failed_at else entry
