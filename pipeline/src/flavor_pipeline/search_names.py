"""Search-name forms (#175, AC-11-07, AC-01-10): every non-English name a dish can be searched by, as written and
with its generated variants (flavor_pipeline.variants), each with its norm() key and BCP 47 tag.

One row per input name, input language and normalised form. dbt joins the names to dishes through their source
(Wikidata native labels and alt labels, WorldCuisines aliases, approved LLM drafts) on (name, raw_lang) and builds
the `dish_search_names` mart. `form_norm` is flavor_pipeline.normalize.norm, the same rule as the app's search
`norm()` (apps/web/src/server/search/text.ts), so the app can look a typed name up by key.

Input languages come in three forms: a Wikimedia code (Wikidata), an English language name (WorldCuisines) or a
BCP 47 tag (LLM drafts). `lang` is the BCP 47 tag only when the name's script matches it (AC-08-22), else null.
"""

from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any, Literal

from flavor_pipeline import scripts, variants
from flavor_pipeline.normalize import norm
from flavor_pipeline.quality import Step

FORM_COLUMNS = ["name", "raw_lang", "form", "form_norm", "lang", "kind", "method"]

LangKind = Literal["wikimedia", "language_name", "bcp47"]


@dataclass(frozen=True, order=True)
class NameIn:
    name: str
    raw_lang: str
    lang_kind: LangKind


def _tag(n: NameIn) -> str | None:
    tag = scripts.tag_from_language_name(n.raw_lang) if n.lang_kind == "language_name" else scripts.bcp47(n.raw_lang)
    return tag if tag and scripts.script_matches(n.name, tag) else None


def build_forms(names: Iterable[NameIn]) -> tuple[list[dict[str, Any]], Step]:
    # dbt joins on (name, raw_lang): one input per pair, first in sort order
    unique: dict[tuple[str, str], NameIn] = {}
    for n in sorted(NameIn(n.name.strip(), (n.raw_lang or "").strip(), n.lang_kind) for n in names if n.name):
        unique.setdefault((n.name, n.raw_lang), n)
    inputs = list(unique.values())
    rows: list[dict[str, Any]] = []
    dropped: Counter[str] = Counter()
    by_method: Counter[str] = Counter()
    for n in inputs:
        own = norm(n.name)
        if not own:
            dropped["empty_norm_key"] += 1
            continue
        tag = _tag(n)
        seen = {own}
        rows.append({"name": n.name, "raw_lang": n.raw_lang, "form": n.name, "form_norm": own, "lang": tag,
                     "kind": "as_written", "method": "as_written"})
        for v in variants.variants(n.name, tag):
            k = norm(v.text)
            if k and k not in seen:
                seen.add(k)
                by_method[v.method] += 1
                rows.append({"name": n.name, "raw_lang": n.raw_lang, "form": v.text, "form_norm": k, "lang": v.lang,
                             "kind": "variant", "method": v.method})
    step = Step("search_names", "forms", len(inputs), len(rows), dropped=dict(dropped), notes={
        "names_with_language_tag": sum(1 for r in rows if r["kind"] == "as_written" and r["lang"]),
        "by_method": dict(by_method.most_common()),
        "note": "rows_out = forms (each name as written plus its generated variants), not names",
    })
    return rows, step
