# Country-code side file fixture (issue #264)

An **invented** stand-in for the research side file `country_codes_v24_new.csv` (AC-11-56). Only the column names
(`dish_id`, `country_code`, `country_source`, `note`) follow the real file; every row is made up, on the T-* ids of
the relabel fixture (`../relabel/`) and the staging fixture catalog. The real file stays outside the repo.

- `T-7/egg` (JP, version): its concept has a catalog code (TW), which must win.
- `T-N1/ref` (HK, curated): replaces the loader's region rule (CN).
- `T-N2/ref` (blank, shared): a shared dish, code stays null.
- `T-6/ref` (blank, shared): fills the blank catalog code of a catalog dish.
- `T-1/ref` (CN, curated): must never overwrite the catalog code (JP).

`full_v24/MANIFEST_country_codes.sha256` uses the delivery's `<sha256>  full_v24/<file>` format. The loader refuses
paths git would commit, so tests copy the folder to a temporary directory first. After editing the CSV, update the
manifest (`shasum -a 256 full_v24/country_codes_v24_new.csv`).
