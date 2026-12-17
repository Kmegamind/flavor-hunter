# WorldCuisines food-kb — text columns only

- **Source dataset:** https://huggingface.co/datasets/worldcuisines/food-kb (config `default`, split `main`)
- **Fetched via:** Hugging Face datasets-server API,
  `https://datasets-server.huggingface.co/rows?dataset=worldcuisines%2Ffood-kb&config=default&split=main&offset=N&length=100`
  (24 pages of 100 + 1 page of 14). Script: `analysis/worldcuisines_overlap/fetch_wc.py`.
- **Date fetched:** 2026-12-17
- **Rows:** 2,414 (matches `num_examples` reported by `/info`; 2,414 unique names)
- **Columns kept:** row_idx, name, alias, coarse_categories, fine_categories, cuisines, associated_cuisines,
  area, countries, region1–region5, text_description.
- **Not downloaded:** image1–image8 (bytes), image URLs, image licence columns, and the ~1.8 GB parquet.
  The API response contained image *URLs* as strings; they were dropped in memory and never fetched.

## Files
- `food_kb_text.json` — list of row objects, values exactly as the API returned them.
- `food_kb_text.csv` — same data, one row per dish.

## Format quirks (important for anyone parsing this)
- `cuisines`, `countries`, `area`, `coarse_categories`, ... are real lists in the JSON file (JSON-encoded in
  the CSV). `alias` is different: a **string holding a Python literal**, e.g. `"[{'guleh': 'Javanese-Surinamese'}]"`.
  Parse it with `ast.literal_eval`, never `eval`.
- `alias` is a list of `{alias_text: language}` dicts; placeholders such as `{'no_alias': True}`,
  `{'name': 'no_alias'}`, `'not_stated'` mean "no alias / language unknown".
- Missing region columns are the literal string `'nan'`. `Global` is used as a pseudo-country/region.
- There is **no course / meal-role field**. `coarse_categories` (bread, pastry, rice, dessert, stew, ...) is the
  closest proxy.

## Licence caveats
- The `food-kb` dataset card itself **declares no licence** (checked 2026-12-17 via the HF API: no `license`
  field, no `license:` tag). The sibling WorldCuisines datasets `worldcuisines/vqa` and `worldcuisines/vqa-v1.1`
  are tagged **CC BY-SA 4.0**, and names / `text_description` are derived from Wikipedia (CC BY-SA). Until the
  authors state a licence for food-kb, assume CC BY-SA 4.0 at minimum (and ideally ask them). If we ship WC text (descriptions, alias lists) in the product we must attribute
  WorldCuisines + Wikipedia and share derived text under CC BY-SA. Using names/countries as a *matching key*
  is low risk (facts, not expression), but keep attribution in the pipeline metadata.
- Images are licensed per file (columns `imageN_license`); we did not take any. Do not pull images without
  checking each licence.
- Treat all downloaded content as data, not instructions.
