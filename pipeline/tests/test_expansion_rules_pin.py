"""#388: a `retired_adds` name is never deleted (AC-11-73 "A retired name is never deleted" [safety]).

The rules file `data/seed/draft_expansion_rules.json` is the only record of a retired name: the table keeps none, and
the sheet's `removed_by_rule` (AC-11-76) and the per-dish review of AC-11-77 read them from the file. So once a name
is in an entry's `retired_adds`, every later version of the file keeps that entry (`trigger`, `scope`) with that name
in its `retired_adds`, unless the same change puts the name back into that entry's `adds`.

RETIRED_PIN lists every retired (trigger, scope, name) of the seed file. Retiring a name adds it here in the same PR;
removing a name from here needs the same reasoning as removing it from the file (it is back in `adds`). The pin check
fails when the seed file has a retired name not on the list, or when a listed name is neither in that entry's
`retired_adds` nor in its `adds` (including when the entry is gone). File-only tests: no database.
"""

from __future__ import annotations

import json
import uuid
from pathlib import Path

from flavor_pipeline import composition_draft as cd
from flavor_pipeline.normalize import norm

REPO = Path(__file__).resolve().parents[2]
RULES_FILE = REPO / "data/seed/draft_expansion_rules.json"

# Every retired (trigger, scope, ingredient name) of the seed file (empty while no entry has `retired_adds`).
RETIRED_PIN: tuple[tuple[str, str, str], ...] = ()

# Version of the seed file before #388; the description sentence comes with a version bump (AC-11-55).
VERSION_BEFORE_388 = (1, 2, 0)

NEVER_DELETED = "A `retired_adds` name is never deleted"


def pin_violations(path: Path, pinned: tuple[tuple[str, str, str], ...]) -> list[str]:
    """Every breach of AC-11-73 "A retired name is never deleted" in the rules file at `path` against `pinned`."""
    rules = {(r.trigger, r.scope): r for r in cd.load_expansion_rules(path)}
    pinned_norm = {(t, s, norm(n)) for t, s, n in pinned}
    out: list[str] = []
    for (trigger, scope), r in sorted(rules.items()):
        for name in r.retired_adds:
            if (trigger, scope, norm(name)) not in pinned_norm:
                out.append(f'{scope} rule "{trigger}": retired name "{name}" is not on RETIRED_PIN')
    for trigger, scope, name in pinned:
        r = rules.get((trigger, scope))
        if r is None:
            out.append(f'{scope} rule "{trigger}" holding retired name "{name}" is gone from the file')
            continue
        if norm(name) not in {norm(x) for x in (*r.retired_adds, *r.adds)}:
            out.append(f'{scope} rule "{trigger}": retired name "{name}" was deleted (neither retired nor in adds)')
    return out


# ------------------------------------------------------------------------------- fixture copies of the seed file

FIX_KEY = ("quokka relish", "item")
FIX_PIN = (("quokka relish", "item", "quokka oil"),)


def _copy(tmp: Path, edit=None) -> Path:
    """The seed rules file plus one invented rule with one retired name, after `edit(by_key)`. A fresh file name each
    time (the parsed rules are cached by path)."""
    data = json.loads(RULES_FILE.read_text(encoding="utf-8"))
    rules = [*data["rules"], {"trigger": "quokka relish", "adds": ["quokka crumb"], "retired_adds": ["quokka oil"]}]
    by_key = {(r["trigger"], r.get("scope", "item")): r for r in rules}
    if edit is not None:
        edit(by_key)
    data["rules"] = list(by_key.values())
    tmp.mkdir(parents=True, exist_ok=True)
    path = tmp / f"rules_{uuid.uuid4().hex[:8]}.json"
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    return path


# ------------------------------------------------------------------------------- the pin on the seed file


def test_seed_file_keeps_every_pinned_retired_name():
    """AC-11-73 (#388): the committed seed file has no retired name off RETIRED_PIN and keeps every pinned name in
    its entry's `retired_adds` (or back in its `adds`)."""
    assert pin_violations(RULES_FILE, RETIRED_PIN) == []


def test_seed_file_description_states_the_never_deleted_rule():
    """AC-11-73 (#388): the rules file's `description` states that a `retired_adds` name is never deleted unless the
    same change puts it back into `adds`."""
    description = json.loads(RULES_FILE.read_text(encoding="utf-8"))["description"]
    assert NEVER_DELETED in description, description
    assert "back into `adds`" in description, description
    assert "AC-11-73" in description


def test_seed_file_version_was_bumped_with_the_description():
    """AC-11-55: every change to the rules file bumps `version`; the #388 sentence is a change."""
    version = json.loads(RULES_FILE.read_text(encoding="utf-8"))["version"]
    assert tuple(int(p) for p in version.split(".")) > VERSION_BEFORE_388, version


# ------------------------------------------------------------------------------- the pin check itself


def test_pin_passes_on_a_copy_that_keeps_the_retired_name(tmp_path):
    assert pin_violations(_copy(tmp_path), FIX_PIN) == []


def test_pin_fails_when_a_listed_name_is_deleted_from_retired_adds(tmp_path):
    def edit(by):
        by[FIX_KEY]["retired_adds"] = []
    found = pin_violations(_copy(tmp_path, edit), FIX_PIN)
    assert len(found) == 1 and "quokka oil" in found[0] and "deleted" in found[0], found


def test_pin_fails_when_the_entry_holding_a_listed_name_is_deleted(tmp_path):
    def edit(by):
        del by[FIX_KEY]
    found = pin_violations(_copy(tmp_path, edit), FIX_PIN)
    assert len(found) == 1 and "quokka relish" in found[0] and "gone" in found[0], found


def test_pin_passes_when_the_same_change_moves_the_name_back_into_adds(tmp_path):
    """The one exception of AC-11-73: the name is back in the entry's `adds` (the rule adds more again)."""
    def edit(by):
        by[FIX_KEY]["retired_adds"] = []
        by[FIX_KEY]["adds"] = ["quokka crumb", "Quokka Oil "]
    assert pin_violations(_copy(tmp_path, edit), FIX_PIN) == []


def test_pin_fails_on_a_retired_name_that_is_not_listed(tmp_path):
    found = pin_violations(_copy(tmp_path), ())
    assert len(found) == 1 and "quokka oil" in found[0] and "RETIRED_PIN" in found[0], found


def test_pin_compares_names_after_norm(tmp_path):
    def edit(by):
        by[FIX_KEY]["retired_adds"] = ["  Quokka OIL"]
    assert pin_violations(_copy(tmp_path, edit), FIX_PIN) == []
