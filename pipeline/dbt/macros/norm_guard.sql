{#- AC-11-103 Guard (#418, coordinator decision 2026-12-30; review B2; an allow set since safety re-check round 2b,
    coordinator default 2026-12-30) [safety]: the rows whose `column_name` holds a character of NORM_GUARD (macro
    norm_guard_class, generated from flavor_pipeline.unicode_classes, the one definition: every character except
    printable ASCII and GUARD_ALLOWED_LATIN) or differs from its NFC form (a decomposed text; SQL lexicon_norm read
    it differently from Python until AC-11-113, #424, gave lexicon_fold an NFC step; the check stays, stricter). Each failing row names the dish, the field (the column name), the text, the first
    refused character as `U+XXXX` and its 1-based position (both null only when the text's one fault is that it is not
    NFC). Error severity (the default), so `publish` refuses. Used on the published and draft ingredient texts and the
    hidden-risk text. regexp_instr needs Postgres 15 or newer. -#}
{% test norm_guard_free(model, column_name) %}
select
    f.dish_id,
    '{{ column_name }}'::text as field,
    f.offending_text,
    case when f.pos > 0 then 'U+' || upper(lpad(f.hex, greatest(4, length(f.hex)), '0')) end as code_point,
    nullif(f.pos, 0) as position
from (
    select
        r.dish_id,
        r.offending_text,
        regexp_instr(r.offending_text, {{ norm_guard_class() }}) as pos,
        to_hex(ascii(substr(r.offending_text, regexp_instr(r.offending_text, {{ norm_guard_class() }}), 1))) as hex
    from (
        select dish_id, {{ column_name }} as offending_text
        from {{ model }}
        where {{ column_name }} ~ {{ norm_guard_class() }}
           or {{ column_name }} is not nfc normalized
    ) as r
) as f
{% endtest %}
