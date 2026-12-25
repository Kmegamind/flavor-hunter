# Popularity fixture (issue #259)

A small, **invented** stand-in for the research session's popularity delivery (`pop-v1`). Only the column header
is copied from the real `dish_popularity.csv` (28 columns); every row value is made up, ASCII only, so no real
popularity data is published. The real file stays outside the repo and is passed to the loader as a path argument.

Layout mirrors the delivery: the manifest sits next to the CSV and lists paths relative to its own folder
(`<sha256>  dish_popularity.csv`, the `sha256sum` format), plus entries for files the loader does not read
(including one `../` path, as in the real manifest).

- `pop_v1/dish_popularity.csv`: 11 rows on the dish ids of the staging fixture catalog and the relabel fixture
  (`../relabel/README.md`). Deliberately absent:
  - `T-7/egg` (a version row of concept `T-7`): it must inherit its concept's popularity from `T-7/ref`;
  - `T-10/ref` (a catalog dish): with no row it gets `pop_global = 0.05`, `pop_source = none`.
  - Every `pop_source` value appears (`wikimedia`, `wikimedia_parent_x0.8`, `none`); every `none` row has 0.05.
  - `pop_home_CN` is set (with `pop_home_CN_source`) only on the region-China rows `T-2/ref`, `T-7/ref`,
    `T-9/ref`, `T-N1/ref` (exactly `0`, which must stay 0, not null) and `T-N2/ref`; it is empty elsewhere and must
    stay null, never 0. Each `china_tier` value (`everyday`, `well_known`, `regional`, `rare`) appears.
  - Boundaries: `T-9/ref` has `pop_global = 1` and `pop_home_CN = 1`; `T-11/ref` has `pop_global = 0`.
  - The columns that must never be loaded carry marker values: `wd_qid` starts with `QFIXTUREMARK`,
    `match_via` is `marker-match-via`, `sitelinks` 987651, every `pv60d_*` 8642097, `xcf_recipes` 424241 and
    `p_eaten_owner` 0.987654.
- `pop_v1/MANIFEST_pop-v1.sha256`: the fixture's own sha256 values.
- `pop_v1/MANIFEST_pop-v1.broken.sha256`: the same with the last digit of the CSV hash changed.

The loader refuses paths git would commit, so the tests copy this folder to a temporary directory first
(`make_popularity_delivery` in `../../conftest.py`). After editing the CSV, update the manifest
(`shasum -a 256 pop_v1/dish_popularity.csv`) and keep the broken copy one digit off.
