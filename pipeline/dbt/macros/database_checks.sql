{#- AC-11-103 SQL = Python (d), review B1 (#418) [safety]: SQL lexicon_norm splits words by this database's [:alnum:],
    which follows the database's own Unicode tables; the generated classes of unicode_classes.sql assume it knows every
    letter and decimal digit of Python's Unicode data (flavor_pipeline.unicode_classes.is_python_alnum). One row per
    such code point that is not [:alnum:] here, so `dbt build` and `publish` stop on a database with older tables.
    One direction only: a letter only the database knows is unassigned in Python, so it is a separator and a norm_gap
    character (fails closed already). It reads no table (`model` is unused), so it also runs, and fails rather than
    errors, on an empty database. Attached to dim_dish under the name assert_database_alnum_matches_unicode, so the
    publish gates (publish.GATE_SELECT) run it; error severity (the project default). -#}
{% test database_alnum_matches_unicode(model) %}
select r.first_cp, r.last_cp, g.cp as code_point
from {{ python_alnum_ranges() }} as r (first_cp, last_cp)
cross join lateral generate_series(r.first_cp, r.last_cp) as g (cp)
where chr(g.cp) !~ '[[:alnum:]]'
{% endtest %}
