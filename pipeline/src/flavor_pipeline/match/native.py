"""Wikidata native-language labels (CC0) -> native-name candidates (AC-11-07).

Raw file: data/external/wikidata/native_labels.json, from the `native_labels` query in fetch/wikidata.py: the
item's label in each official language (P37, language code P424) of its country of origin or its cuisine's
country. Kept: a non-English label that differs from the English one, for an item that staging kept as a dish.
dbt joins these to counted Wikidata matches (int_dish_native_name_candidates); feature 08 may show them.
"""

import re
from collections import Counter
from typing import Any

from flavor_pipeline.fetch.wikidata import LICENCE
from flavor_pipeline.normalize import key
from flavor_pipeline.quality import Step

QUERY_NAME = "native_labels"
SOURCE = "wikidata"
COLUMNS = ["qid", "source", "lang", "native_name", "licence"]
LANG_CODE = re.compile(r"^[a-z]{2,3}(-[a-z0-9]+)*$", re.IGNORECASE)  # same check as raw.wd_native_labels


def native_labels(raw: list[dict[str, str]], wd_rows: list[dict[str, Any]]
                  ) -> tuple[list[dict[str, Any]], Step]:
    english = {r["qid"]: r["label"] for r in wd_rows}
    dropped: Counter[str] = Counter()
    seen: set[tuple[str, str, str]] = set()
    rows: list[dict[str, Any]] = []
    for r in raw:
        qid, lang, label = r.get("item", ""), (r.get("lang") or "").strip(), (r.get("label") or "").strip()
        if qid not in english:
            dropped["not_a_kept_dish"] += 1
        elif not lang or not label:
            dropped["no_language_or_label"] += 1
        elif not LANG_CODE.match(lang):
            dropped["invalid_language_code"] += 1
        elif lang.lower() == "en" or lang.lower().startswith("en-"):
            dropped["english"] += 1
        elif key(label) == key(english[qid]):
            dropped["same_as_english_label"] += 1
        elif (qid, lang, label) in seen:
            dropped["duplicate"] += 1
        else:
            seen.add((qid, lang, label))
            rows.append({"qid": qid, "source": SOURCE, "lang": lang, "native_name": label, "licence": LICENCE})
    rows.sort(key=lambda x: (x["qid"], x["lang"], x["native_name"]))
    step = Step(SOURCE, "native_labels", len(raw), len(rows), dropped=dict(dropped.most_common()), notes={
        "items_with_native_name": len({x["qid"] for x in rows}),
        "languages": dict(Counter(x["lang"] for x in rows).most_common(25)),
    })
    return rows, step
