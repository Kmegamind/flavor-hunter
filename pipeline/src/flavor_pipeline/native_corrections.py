"""Hand corrections of native dish names (#365, AC-11-63).

`data/seed/native_name_corrections.json` holds one entry per dish id: a `native_name` in the dish's own language
(with its BCP 47 `lang`), or `null` meaning "this dish has no native name", plus the `reason` and the `issue`.
`flavor-pipeline load` refills `raw.native_name_corrections` from it (the file is the only source); dbt applies the
entries (`dish_search_names`, `dim_dish.native_name_none`) and checks the language rule (AC-11-62) and the English-key
rule, which need the catalog.

This module checks the file's format before anything is written: a repeated `dish_id`, a blank name, a name whose
script does not match its `lang` (flavor_pipeline.scripts, AC-08-22), `lang` set without a name or missing with one,
a blank `reason` or `issue`, or `pinned: true` on a null entry refuses the whole file.

`pinned: true` (spec 5b6deb6) marks a hand-reviewed name kept although its language fails the AC-11-62 rule for the
dish; only a pinned entry is exempt from that rule, and only for its own name.

The file is plain UTF-8: the names are written in their own script (CLAUDE.md English-only rule, exception for this
file); every other field is English.
"""

import json
from dataclasses import dataclass
from pathlib import Path

from flavor_pipeline import scripts
from flavor_pipeline.database import REPO_ROOT

CORRECTIONS_PATH = REPO_ROOT / "data" / "seed" / "native_name_corrections.json"
SOURCE = "flavor_hunter_native_name_corrections"
TABLE = "native_name_corrections"
COLUMNS = ("dish_id", "native_name", "lang", "reason", "issue", "file_version", "pinned")


class NativeCorrectionsError(ValueError):
    """The corrections file breaks the format (AC-11-63): nothing is loaded."""


@dataclass(frozen=True)
class NativeCorrection:
    dish_id: str
    native_name: str | None
    lang: str | None
    reason: str
    issue: str
    file_version: str
    pinned: bool = False

    def row(self) -> tuple[str, str | None, str | None, str, str, str, bool]:
        return (self.dish_id, self.native_name, self.lang, self.reason, self.issue, self.file_version, self.pinned)


def _text(entry: dict, field: str, where: str) -> str:
    v = entry.get(field)
    if not isinstance(v, str) or not v.strip():
        raise NativeCorrectionsError(f"{where}: `{field}` must be a non-blank string")
    return v.strip()


def parse(doc: object, name: str = "native_name_corrections.json") -> tuple[NativeCorrection, ...]:
    """The checked entries of a parsed corrections document."""
    if not isinstance(doc, dict):
        raise NativeCorrectionsError(f"{name}: the top level must be an object")
    version = doc.get("version")
    if not isinstance(version, str) or not version.strip():
        raise NativeCorrectionsError(f"{name}: `version` must be a semver string")
    if doc.get("source") != SOURCE:
        raise NativeCorrectionsError(f"{name}: `source` must be {SOURCE!r}")
    entries = doc.get("corrections")
    if not isinstance(entries, list):
        raise NativeCorrectionsError(f"{name}: `corrections` must be a list")
    out: list[NativeCorrection] = []
    seen: set[str] = set()
    for i, e in enumerate(entries):
        where = f"{name}: corrections[{i}]"
        if not isinstance(e, dict):
            raise NativeCorrectionsError(f"{where}: each entry must be an object")
        dish_id = _text(e, "dish_id", where)
        where = f"{name}: {dish_id}"
        if dish_id in seen:
            raise NativeCorrectionsError(f"{where}: dish_id appears more than once")
        seen.add(dish_id)
        for field in ("native_name", "lang"):
            if field not in e:
                raise NativeCorrectionsError(f"{where}: `{field}` is missing (write null for no native name)")
        native, lang = e["native_name"], e["lang"]
        if native is None:
            if lang is not None:
                raise NativeCorrectionsError(f"{where}: `lang` is set but `native_name` is null")
        else:
            if not isinstance(native, str) or not native.strip():
                raise NativeCorrectionsError(f"{where}: `native_name` must be a non-blank string or null")
            if native != native.strip():
                raise NativeCorrectionsError(f"{where}: `native_name` has leading or trailing spaces")
            if not isinstance(lang, str) or not lang.strip():
                raise NativeCorrectionsError(f"{where}: `native_name` is set but `lang` is missing")
            tag = scripts.bcp47(lang)
            if tag != lang:
                raise NativeCorrectionsError(f"{where}: `lang` {lang!r} is not a BCP 47 tag as written "
                                             f"(expected {tag!r})")
            if not scripts.script_matches(native, lang):
                raise NativeCorrectionsError(f"{where}: the script of `native_name` does not match `lang` {lang!r}")
        pinned = e.get("pinned", False)
        if not isinstance(pinned, bool):
            raise NativeCorrectionsError(f"{where}: `pinned` must be true or false")
        if pinned and native is None:
            raise NativeCorrectionsError(f"{where}: `pinned` is true on a null entry (only a name can be pinned)")
        out.append(NativeCorrection(dish_id, native, lang, _text(e, "reason", where), _text(e, "issue", where),
                                    version.strip(), pinned))
    return tuple(out)


def load_corrections(path: Path = CORRECTIONS_PATH) -> tuple[NativeCorrection, ...]:
    """Read and check the corrections file; a missing file is an error (the committed file is the source)."""
    try:
        doc = json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError as e:
        raise NativeCorrectionsError(f"{path} not found") from e
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise NativeCorrectionsError(f"{Path(path).name}: not valid UTF-8 JSON: {e}") from e
    return parse(doc, Path(path).name)
