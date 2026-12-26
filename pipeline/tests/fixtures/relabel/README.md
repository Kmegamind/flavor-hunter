# Relabel fixture (issue #258)

A small, **invented** stand-in for the research session's relabel delivery (rubric v2.3 + v2.4). Only the column
headers are copied from the real `staged_dishes_v2.4.csv` (111 columns) and `staged_flavour_sources_v2.4.csv`;
every row value is made up, ASCII only, so no real relabel output is published. The real files stay outside the repo.

Layout mirrors the delivery: the manifest sits in `full_v24/` and lists paths relative to its parent folder
(`<sha256>  full_v24/<file>`, the `sha256sum` format), plus entries for files the loader does not read.

- `full_v24/staged_dishes_v2.4.csv`: 13 rows on the ids of the staging fixture catalog (`T-1/ref` ... `T-12/ref`),
  plus one version row (`T-7/egg`, concept `T-7`, `T-7/ref` is the common version) and two new dishes
  (`T-N1/ref`, `T-N2/ref`). Rows carry `rubric_version` v2.3 and v2.4; every v2.4 enum value (`sour_savoury`,
  `game`, `insect`, `rice_roll`, ...) appears at least once; boundary values sit exactly on the consistency limits
  (sweet_salty sweet 0.25, funky_savoury funky_ferment 0.5, porridge sauce_thickness 0.5, broth sauce_amount 0.85,
  numbing source 0.25 with numbing 0). `T-3/ref` has an empty `version_note` (published as null, AC-11-44);
  `T-7/ref` has the variant label `classic` where the catalog has none.
  Practicality (#281): `T-9/ref` (main, meal-eligible) takes 15 minutes with home_make_difficulty 0 and `T-12/ref`
  (main, meal-eligible) takes 20 minutes, so Cook at home has a dish within the time limit at every hunger level
  (15 / 45 / 25 min) and a difficulty of 0 must be published as 0, not null. The audit columns (`v23_*`, `changed_fields_v24`, `selection_v24`) are
  filled on `T-2/ref` and `T-12/ref` and carry the marker text `audit-marker`, which must never reach the database.
- `full_v24/staged_flavour_sources_v2.4.csv`: the 16 flavour-source families per dish.
- `full_v24/MANIFEST_outputs_v2.4.sha256`: the fixture's own sha256 values.
- `full_v24/MANIFEST_outputs_v2.4.broken.sha256`: the same with one digit of the dishes hash changed.

The loader refuses paths git would commit, so the tests copy this folder to a temporary directory first. After
editing a CSV, update the manifest (`shasum -a 256 full_v24/*.csv`) and keep the broken copy one digit off.
