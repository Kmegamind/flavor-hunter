"""WorldCuisines food-kb, TEXT columns only, via the Hugging Face datasets-server /rows API.

Port of analysis/worldcuisines_overlap/fetch_wc.py. Image columns arrive as URL strings in the API
response; they are dropped in memory and never downloaded.
"""

import csv
import io
import json
import time
from pathlib import Path
from typing import Any

from flavor_pipeline.fetch import sync_source
from flavor_pipeline.fetch.http import FetchError, Sleep, Transport, request_json, urllib_transport
from flavor_pipeline.io import atomic_write_text

SOURCE = "worldcuisines"
DATASET_URL = "https://huggingface.co/datasets/worldcuisines/food-kb"
ROWS_URL = ("https://datasets-server.huggingface.co/rows?dataset=worldcuisines%2Ffood-kb"
            "&config=default&split=main")
LICENCE = "unstated on the dataset card; treat as CC BY-SA 4.0 (see SOURCE.md)"
KEEP = ["name", "alias", "coarse_categories", "fine_categories", "cuisines", "associated_cuisines",
        "area", "countries", "region1", "region2", "region3", "region4", "region5", "text_description"]
JSON_FILE, CSV_FILE = "food_kb_text.json", "food_kb_text.csv"


def fetch_rows(*, page_size: int = 100, transport: Transport = urllib_transport,
               sleep: Sleep = time.sleep, pause: float = 0.5) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    off, total = 0, None
    while total is None or off < total:
        d = request_json(f"{ROWS_URL}&offset={off}&length={page_size}", transport=transport, sleep=sleep)
        total = d["num_rows_total"]
        for item in d["rows"]:
            rec = {k: item["row"].get(k) for k in KEEP}
            rec["row_idx"] = item["row_idx"]
            rows.append(rec)
        if not d["rows"]:
            break
        off += page_size
        sleep(pause)
    if total is not None and len(rows) != total:
        raise FetchError(f"WorldCuisines: got {len(rows)} rows, API reports {total}")
    return rows


def to_csv_text(rows: list[dict[str, Any]]) -> str:
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=["row_idx", *KEEP])
    w.writeheader()
    for r in rows:
        w.writerow({k: (json.dumps(v, ensure_ascii=False) if isinstance(v, (list, dict)) else v)
                    for k, v in r.items()})
    return buf.getvalue()


def fetch(out_dir: Path, *, refresh: bool = False, offline: bool = False,
          transport: Transport = urllib_transport, sleep: Sleep = time.sleep) -> dict[str, Any]:
    def run() -> None:
        rows = fetch_rows(transport=transport, sleep=sleep)
        atomic_write_text(out_dir / JSON_FILE, json.dumps(rows, ensure_ascii=False, indent=1))
        atomic_write_text(out_dir / CSV_FILE, to_csv_text(rows))

    return sync_source(out_dir, source=SOURCE, source_url=DATASET_URL, licence=LICENCE,
                       groups=[("food_kb", [JSON_FILE, CSV_FILE], run)], refresh=refresh,
                       offline=offline, extra={"api_url": ROWS_URL, "columns_kept": ["row_idx", *KEEP]})
