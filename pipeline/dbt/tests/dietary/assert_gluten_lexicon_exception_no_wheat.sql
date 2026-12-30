{{ config(severity='error') }}
-- AC-11-84 (#387, rewritten 2026-12-29) [safety]: a gluten lexicon exception that contains a gluten evidence term
-- must also be a seed exception. Lexicon matching rule 3 ignores a gluten term inside a gluten `exception`, and the
-- gluten evidence of AC-11-80 also reads the lexicon's gluten exceptions, so an exception containing an evidence term
-- (for example `wheat starch noodle`) would hide a required gluten ingredient from the compatible-label check of
-- AC-11-09 and from the evidence of AC-11-81 unless it is a deliberate, reviewed seed row.
-- One row per gluten exception (raw.ingredient_lexicon, kind `exception`, key `gluten`) that contains a `term` row or
-- a `sauce_term` row of the seed wheat_evidence (AC-11-80; sauce terms added for #399, AC-11-84 rewritten: the
-- soy-sauce match of AC-11-85 reads the same exceptions) as whole words with the plural endings (matching rules 1 and
-- 2, macro phrase_spans) and is not, as the same exact text, a row of kind `exception` of that seed.
-- `buckwheat flour` and `soy flour` pass as seed exceptions; `rice noodle` and `root beer` contain no evidence term
-- or sauce term; the one word `soybean` is not the sauce term `soy`. Select only; Postgres 15 compatible.
-- pipeline/tests/test_lexicon.py checks the lexicon file against the seed file the same way before any database
-- step; pipeline/tests/test_gluten_lexicon_exception_no_wheat.py breaks copies.
with evidence_terms as (
    select phrase
    from {{ ref('wheat_evidence') }}
    where kind in ('term', 'sauce_term') and coalesce(trim(phrase), '') <> ''
),

seed_exceptions as (
    select phrase
    from {{ ref('wheat_evidence') }}
    where kind = 'exception'
),

gluten_exceptions as (
    select term as exception, string_to_array({{ lexicon_norm('term') }}, ' ') as w
    from {{ source('raw', 'ingredient_lexicon') }}
    where key = 'gluten' and kind = 'exception'
)

select x.exception, string_agg(t.phrase, ', ' order by t.phrase) as evidence_terms
from gluten_exceptions as x
cross join evidence_terms as t
where exists (select 1 from {{ phrase_spans('x.w', 't.phrase') }} as o)
  and not exists (select 1 from seed_exceptions as s where s.phrase = x.exception)
group by x.exception
