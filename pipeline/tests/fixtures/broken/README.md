# Broken fixtures (issue #25)

Each `.sql` file here breaks the built dish marts in one way. `pipeline/tests/test_gates_fail_on_broken_fixture.py`
builds the marts once from the staging fixtures, then for each file clones that database, runs the file, runs
`flavor-pipeline dbt test` on the tests the file names and checks the outcome:

- `-- fails: <dbt test name>`: the test must fail and the run must exit non-zero, because every gate is an
  error-severity test (AC-11-08). A file may name several tests; each must fail.
- `-- errors: <dbt test name>`: the test query itself cannot run on the broken row (e.g. invalid JSON in the
  grammar); dbt reports `error` and the run exits non-zero too.
- `-- passes: <dbt test name>`: the test must still pass. These `allowed_*` files keep the gates from being
  stricter than the rules (for example, an optional ingredient is a variant, not a contradiction).

Statements end in `;` at the end of a line. Every `insert`, `update` or `delete` must change at least one row, so
a fixture cannot silently stop breaking anything. Rows are picked with `(select min(dish_id) ...)`, so the files
do not depend on fixture dish ids.
