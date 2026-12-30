{{ config(severity='error') }}
-- AC-11-91 (#394) [safety]: the free-from list, the dbt seed `nut_sesame_evidence`
-- (data/seed/dietary/nut_sesame_evidence.csv: rule, kind, phrase, note), is well formed. One row per problem:
--   a null or blank rule, kind or phrase (allowed null rate 0; `note` is read by nothing and may be blank); a rule
--   other than `peanut`, `treenut` or `sesame`; a kind other than `free_from`; a repeated (rule, phrase) pair; a phrase
--   that is not equal to its own lexicon normalisation (macro lexicon_norm, matching rule 1); a phrase with fewer
--   than two words (so a single word such as `nut` can never stop evidence); a phrase that neither
--   ends with the word `free` nor starts with the word `no` or `without` (so no bare term can silence evidence); row
--   counts per rule other than 8 peanut / 6 treenut / 4 sesame.
-- Select only; Postgres 15 compatible. pipeline/tests/test_nut_sesame_evidence.py breaks a copy once per problem and
-- reads the `problem` column.
with seed as (
    select rule, kind, phrase
    from {{ ref('nut_sesame_evidence') }}
),

phrase_words as (
    select rule, kind, phrase, string_to_array(phrase, ' ') as w
    from seed
    where coalesce(trim(phrase), '') <> ''
),

expected_counts (rule, n) as (
    values ('peanut', 8), ('treenut', 6), ('sesame', 4)
),

actual_counts as (
    select rule, count(*) as n
    from seed
    group by rule
)

select rule, kind, phrase, 'rule null or blank' as problem
from seed
where coalesce(trim(rule), '') = ''

union all

select rule, kind, phrase, 'kind null or blank'
from seed
where coalesce(trim(kind), '') = ''

union all

select rule, kind, phrase, 'phrase null or blank'
from seed
where coalesce(trim(phrase), '') = ''

union all

select rule, kind, phrase, 'rule not peanut, treenut or sesame'
from seed
where coalesce(trim(rule), '') <> '' and rule not in ('peanut', 'treenut', 'sesame')

union all

select rule, kind, phrase, 'kind not free_from'
from seed
where coalesce(trim(kind), '') <> '' and kind <> 'free_from'

union all

select rule, min(kind), phrase, 'rule and phrase repeated'
from seed
where coalesce(trim(phrase), '') <> ''
group by rule, phrase
having count(*) > 1

union all

select rule, kind, phrase, 'phrase not lexicon-normalised'
from seed
where coalesce(trim(phrase), '') <> '' and phrase <> {{ lexicon_norm('phrase') }}

union all

select rule, kind, phrase, 'phrase has fewer than two words'
from phrase_words
where cardinality(array_remove(w, '')) < 2

union all

select rule, kind, phrase, 'phrase neither ends with free nor starts with no or without'
from phrase_words
where not (w[cardinality(w)] = 'free' or w[1] in ('no', 'without'))

union all

select e.rule, null, null, 'row count per rule not 8 / 6 / 4'
from expected_counts as e
left join actual_counts as a on a.rule = e.rule
where coalesce(a.n, 0) <> e.n
