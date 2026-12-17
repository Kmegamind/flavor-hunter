"""Fetch WorldCuisines food-kb TEXT columns only via the HF datasets-server /rows API.
Image columns come back as URL strings in the API response; they are dropped here and never downloaded."""
import json, sys, time, urllib.request, csv, pathlib

OUT = pathlib.Path(sys.argv[1])
KEEP = ['name', 'alias', 'coarse_categories', 'fine_categories', 'cuisines', 'associated_cuisines',
        'area', 'countries', 'region1', 'region2', 'region3', 'region4', 'region5', 'text_description']
BASE = "https://datasets-server.huggingface.co/rows?dataset=worldcuisines%2Ffood-kb&config=default&split=main"
rows, off, total = [], 0, None
while total is None or off < total:
    url = f"{BASE}&offset={off}&length=100"
    for attempt in range(5):
        try:
            with urllib.request.urlopen(url, timeout=60) as r:
                d = json.load(r)
            break
        except Exception as e:
            print("retry", off, e); time.sleep(3 * (attempt + 1))
    else:
        sys.exit(f"failed at offset {off}")
    total = d['num_rows_total']
    for item in d['rows']:
        rec = {k: item['row'].get(k) for k in KEEP}
        rec['row_idx'] = item['row_idx']
        rows.append(rec)
    off += 100
    time.sleep(0.5)
print("fetched", len(rows), "of", total)
OUT.mkdir(parents=True, exist_ok=True)
(OUT / 'food_kb_text.json').write_text(json.dumps(rows, ensure_ascii=False, indent=1))
with open(OUT / 'food_kb_text.csv', 'w', newline='') as f:
    w = csv.DictWriter(f, fieldnames=['row_idx'] + KEEP)
    w.writeheader()
    for r in rows:
        w.writerow({k: (json.dumps(v, ensure_ascii=False) if isinstance(v, (list, dict)) else v) for k, v in r.items()})
