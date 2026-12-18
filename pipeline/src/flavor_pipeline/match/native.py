"""Wikidata native-language labels and alt labels (CC0) -> native-name candidates (AC-11-07, #175).

Raw files: data/external/wikidata/native_labels.json and native_altlabels.json, from the queries of the same name
in fetch/wikidata.py: the item's labels (alt labels) in the language family of an official language (P37, code
P424) of its country of origin or its cuisine's country. Kept: a non-English name that differs from the English
label and whose script matches its language tag (AC-08-22, flavor_pipeline.scripts), for an item that staging kept
as a dish. dbt joins the labels to counted Wikidata matches (int_dish_native_name_candidates; feature 08 may show
them); labels and alt labels both become search names (dish_search_names).
"""

import re
from collections import Counter
from typing import Any

from flavor_pipeline import scripts
from flavor_pipeline.fetch.wikidata import LICENCE
from flavor_pipeline.normalize import key
from flavor_pipeline.quality import Step

QUERY_NAME = "native_labels"
ALT_QUERY_NAME = "native_altlabels"
SOURCE = "wikidata"
COLUMNS = ["qid", "source", "lang", "native_name", "licence"]
LANG_CODE = re.compile(r"^[a-z]{2,3}(-[a-z0-9]+)*$", re.IGNORECASE)  # same check as raw.wd_native_labels


def native_labels(raw: list[dict[str, str]], wd_rows: list[dict[str, Any]], query_name: str = QUERY_NAME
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
        elif not scripts.script_matches(label, lang):
            dropped["script_does_not_match_language"] += 1
        elif (qid, lang, label) in seen:
            dropped["duplicate"] += 1
        else:
            seen.add((qid, lang, label))
            rows.append({"qid": qid, "source": SOURCE, "lang": lang, "native_name": label, "licence": LICENCE})
    rows.sort(key=lambda x: (x["qid"], x["lang"], x["native_name"]))
    step = Step(SOURCE, query_name, len(raw), len(rows), dropped=dict(dropped.most_common()), notes={
        "items_with_native_name": len({x["qid"] for x in rows}),
        "languages": dict(Counter(x["lang"] for x in rows).most_common(25)),
    })
    return rows, step
