{#- AC-11-103 SQL = Python (c), guard (#418, coordinator decision 2026-12-30; review B2) [safety]: the rows whose
    `column_name` holds a character of NORM_GUARD (macro norm_guard_class, generated from
    flavor_pipeline.unicode_classes, the one list of them, two-way since safety review round 2 R2-1: characters
    around which one side, Python `norm` or SQL `lexicon_norm`, finds fewer words than the other, so one side's
    lexicon checks would be looser on that text, plus every code point
    unassigned (Cn) in Python's Unicode version, which a newer database ICU may call a letter) or differs from its NFC
    form (a decomposed text, which SQL lexicon_norm reads differently from Python). Error severity (the default), so
    `publish` refuses. Used on the published and draft ingredient texts and the hidden-risk text. -#}
{% test norm_guard_free(model, column_name) %}
select {{ column_name }} as offending_text
from {{ model }}
where {{ column_name }} ~ {{ norm_guard_class() }}
   or {{ column_name }} is not nfc normalized
{% endtest %}
