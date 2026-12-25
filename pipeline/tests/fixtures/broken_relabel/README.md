# Broken relabel fixtures (issue #258)

Each `.sql` file breaks the loaded relabel catalog in one way. `pipeline/tests/test_relabel_dbt.py` loads the
staging fixtures and the relabel fixture (`../relabel/`) into a throwaway database and runs `dbt build` once; for
each file it then clones that database, loosens the raw relabel tables (drops their constraints, `not null` and
enum types, so a broken value can be written at all: the dbt tests must catch it even if a constraint is missing),
runs the file, rebuilds the relabel staging models and runs the tests the file names:

- `-- fails: <dbt test name>`: the test must fail and the run must exit non-zero (error severity, AC-11-42).
- `-- passes: <dbt test name>`: the test must still pass (the check is not stricter than the rule).

Statements end in `;` at the end of a line, and every `insert`, `update` or `delete` must change at least one row.
Rows are picked by the fixture's invented dish ids (`T-1/ref` ... `T-N2/ref`, see `../relabel/README.md`).
