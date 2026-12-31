{{ config(schema='intermediate', materialized='view') }}
-- #431 (AC-11-109 [safety]): one row per stored Claude label row (raw.dietary_claude_labels, AC-11-108), with its
-- combined status. The one place the combined status is computed:
--   combined_status `compatible` (combined_why `agreed`) when both passes say `compatible` and both reasons pass the
--   evidence check; `not_compatible` (`agreed`) when both say `not_compatible`; otherwise `unknown`, with
--   combined_why `doubt` (either pass says `unknown`), else `disagree` (the passes differ), else `evidence_missing`
--   (both `compatible`, a reason fails the check).
-- Evidence check (mechanical only): on the lexicon-normalised reason (macro lexicon_norm), matched as whole words with
-- plural s / es (macro phrase_spans, lexicon matching rules 1 and 2), the reason (1) names one of the rule's subject
-- words, (2) an absence word, (3) a source word, and (4) no doubt or model word. The word lists come only from the
-- dbt seed `claude_label_evidence` (data/seed/dietary/claude_label_evidence.csv), the same file
-- flavor_pipeline/label/claude.py reads.
-- The gate columns int_dietary_derived reads (AC-11-107 Application): is_switched (a), is_input_current (b; the
-- current input_sha256 is macro claude_input_sha256 on the grammar the derivation reads), is_batch_approved (an
-- approval row of the batch with at least n_checked recorded `ok` rows of its review file, all still carrying the
-- stored label hash, AC-11-110 Gate) and
-- is_batch_blocked (a recorded `wrong` on the batch, AC-11-110 Block). A view: it always reads the raw tables as
-- they are now (the dbt tests assert_claude_label_* read it too).
with words as (
    select e.list, nullif(btrim(e.rule), '') as rule, {{ lexicon_norm('e.word') }} as w
    from {{ ref('claude_label_evidence') }} as e
    where coalesce(btrim(e.word), '') <> ''
),

stored as (
    select
        l.*,
        string_to_array({{ lexicon_norm('l.reason_a') }}, ' ') as words_a,
        string_to_array({{ lexicon_norm('l.reason_b') }}, ' ') as words_b
    from {{ source('raw_dietary', 'dietary_claude_labels') }} as l
),

checked as (
    select
        lab.*,
        (select coalesce(bool_or(x.list = 'subject' and x.rule = lab.rule), false)
                and coalesce(bool_or(x.list = 'absence'), false)
                and coalesce(bool_or(x.list = 'source'), false)
                and not coalesce(bool_or(x.list = 'doubt'), false)
         from words as x
         where exists (select 1 from (select x.w as phrase) as q
                       cross join lateral {{ phrase_spans('lab.words_a', 'q.phrase') }} as o)) as is_evidence_a,
        (select coalesce(bool_or(x.list = 'subject' and x.rule = lab.rule), false)
                and coalesce(bool_or(x.list = 'absence'), false)
                and coalesce(bool_or(x.list = 'source'), false)
                and not coalesce(bool_or(x.list = 'doubt'), false)
         from words as x
         where exists (select 1 from (select x.w as phrase) as q
                       cross join lateral {{ phrase_spans('lab.words_b', 'q.phrase') }} as o)) as is_evidence_b
    from stored as lab
),

relabel_era as (
    select
        d.dish_id,
        coalesce(d.is_draft_approved, false) as is_switched,
        case
            when d.is_draft_approved
                then {{ claude_input_sha256('d.flavour_grammar', 'd.hidden_ingredient_risks') }}
            when x.dish_id is not null
                then {{ claude_input_sha256('x.flavour_grammar_draft', 'd.hidden_ingredient_risks') }}
        end as current_input_sha256
    from {{ ref('stg_catalog__dishes') }} as d
    left join {{ ref('int_composition_draft') }} as x on x.dish_id = d.dish_id
    where d.source = 'flavor_hunter_relabel'
      and d.dish_id in (select l.dish_id from stored as l)
),

reviews as (
    select * from {{ source('raw', 'dietary_label_reviews') }}
),

-- the gate, once per batch (label_version, rule), not per row. A review file's rows behind an approval:
-- n_ok `ok` rows, and n_stale rows whose label hash is no longer the stored row's (AC-11-110 Gate, AC-11-67)
review_files as (
    select
        v.label_version,
        v.rule,
        v.review_id,
        count(*) filter (where v.verdict = 'ok') as n_ok,
        count(*) filter (where s.dish_id is null) as n_stale
    from reviews as v
    left join stored as s
      on s.dish_id = v.dish_id and s.rule = v.rule and s.label_version = v.label_version
     and s.label_sha256 = v.label_sha256
    group by v.label_version, v.rule, v.review_id
),

-- approved: an approval row whose review file has at least n_checked recorded `ok` rows for the batch (an approval
-- row without them approves nothing, #431 safety review round 1) and no row whose label hash changed
approved_batches as (
    select distinct a.label_version, a.rule
    from {{ source('raw', 'dietary_label_batch_approvals') }} as a
    join review_files as f on f.label_version = a.label_version and f.rule = a.rule and f.review_id = a.review_id
    where f.n_ok >= greatest(a.n_checked, 1)
      and f.n_stale = 0
),

-- blocked: any recorded `wrong` on the batch (AC-11-110 Block)
blocked_batches as (
    select distinct label_version, rule
    from reviews
    where verdict = 'wrong'
)

select
    c.dish_id,
    c.rule,
    c.status_a,
    c.reason_a,
    c.status_b,
    c.reason_b,
    c.input_sha256,
    c.label_version,
    c.label_sha256,
    case
        when c.status_a = 'compatible' and c.status_b = 'compatible' and c.is_evidence_a and c.is_evidence_b
            then 'compatible'
        when c.status_a = 'not_compatible' and c.status_b = 'not_compatible' then 'not_compatible'
        else 'unknown'
    end::public.dietary_status as combined_status,
    case
        when c.status_a = 'compatible' and c.status_b = 'compatible' and c.is_evidence_a and c.is_evidence_b
            then 'agreed'
        when c.status_a = 'not_compatible' and c.status_b = 'not_compatible' then 'agreed'
        when c.status_a = 'unknown' or c.status_b = 'unknown' then 'doubt'
        when c.status_a <> c.status_b then 'disagree'
        else 'evidence_missing'
    end::text as combined_why,
    c.is_evidence_a,
    c.is_evidence_b,
    coalesce(r.is_switched, false) as is_switched,
    r.current_input_sha256,
    coalesce(c.input_sha256 = r.current_input_sha256, false) as is_input_current,
    ab.rule is not null as is_batch_approved,
    bb.rule is not null as is_batch_blocked
from checked as c
left join relabel_era as r on r.dish_id = c.dish_id
left join approved_batches as ab on ab.label_version = c.label_version and ab.rule = c.rule
left join blocked_batches as bb on bb.label_version = c.label_version and bb.rule = c.rule
