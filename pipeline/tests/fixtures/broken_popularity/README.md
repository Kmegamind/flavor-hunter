# Broken popularity fixtures (issue #259)

Each `.sql` file breaks the loaded popularity in one way. `pipeline/tests/test_popularity_dbt.py` loads the staging
fixtures, the relabel fixture (`../relabel/`) and the popularity fixture (`../popularity/`) into a throwaway database
and runs `dbt build` once; for each file it then clones that database, loosens `raw.dish_popularity` (drops its
constraints, `not null` and enum types, so a broken value can be written at all: the dbt tests must catch it even
if a constraint is missing), runs the file, rebuilds `stg_popularity__dishes` (plus `dim_dish` when the file says
`-- rebuild: dim_dish`) and runs the tests the file names:

- `-- fails: <dbt test name>`: the test must fail and the run must exit non-zero (error severity, AC-11-42).
- `-- passes: <dbt test name>`: the test must still pass (the check is not stricter than the rule).

A file that updates `marts.dim_dish` directly breaks what the mart model itself guarantees (every dish has
`pop_global`; region-China-only home fields; versions share their concept's values); `dim_dish` is then not
rebuilt, so the broken row stays for the test to find.

Statements end in `;` at the end of a line, and every `insert`, `update` or `delete` must change at least one row.
Rows are picked by the fixtures' invented dish ids (`T-1/ref` ... `T-N2/ref`).
