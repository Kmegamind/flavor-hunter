{{ config(severity='error') }}
-- AC-11-84 (#387) [safety]: no gluten exception of the ingredient lexicon shields wheat. Lexicon matching rule 3
-- ignores a gluten term inside a gluten `exception`, so an exception containing `wheat` (for example
-- `wheat starch noodle`) would hide a required wheat ingredient from the compatible-label check of AC-11-09.
-- One row per gluten exception (raw.ingredient_lexicon, kind `exception`, key `gluten`) that contains a `term` row of
-- the wheat evidence seed (AC-11-80; today only `wheat`) as whole words with the plural endings (matching rules 1
-- and 2, macro phrase_spans). `buckwheat flour` and `wheatgrass` pass. The seed's own exceptions are not covered: they
-- never remove a lexicon match. Select only; Postgres 15 compatible. pipeline/tests/test_lexicon.py checks the lexicon
-- file the same way before any database step; pipeline/tests/test_gluten_lexicon_exception_no_wheat.py breaks a copy.
with wheat_terms as (
    select phrase
    from {{ ref('wheat_evidence') }}
    where kind = 'term' and coalesce(trim(phrase), '') <> ''
),

gluten_exceptions as (
    select term as exception, string_to_array({{ lexicon_norm('term') }}, ' ') as w
    from {{ source('raw', 'ingredient_lexicon') }}
    where key = 'gluten' and kind = 'exception'
)

select x.exception, string_agg(t.phrase, ', ' order by t.phrase) as wheat_terms
from gluten_exceptions as x
cross join wheat_terms as t
where exists (select 1 from {{ phrase_spans('x.w', 't.phrase') }} as o)
group by x.exception
