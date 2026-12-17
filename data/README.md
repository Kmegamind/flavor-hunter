# data

- `seed/`: small seed data that we own and publish. `seed/catalog/` is our dish catalog (2,237 LLM-drafted dishes),
  the pipeline's default input; see [`seed/catalog/README.md`](seed/catalog/README.md). Data in `seed/` is
  licensed CC BY 4.0 ([`seed/LICENSE`](seed/LICENSE)).
- `external/<source>/`: raw data from outside sources. **Git-ignored except `SOURCE.md`**, which records
  the URL, fetch date, row count, format quirks and licence. The pipeline fetches the data itself.
