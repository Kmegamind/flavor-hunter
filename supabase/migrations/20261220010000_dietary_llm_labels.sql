-- LLM labels for shellfish, egg and soy behind a human spot-check gate (issue #96, AC-11-15 [safety]).
--
-- raw.dietary_llm_labels: written by `flavor-pipeline run` / `stage` as the staging CSV dietary_llm_labels.csv and
-- refilled by `flavor-pipeline load` with the other raw tables (raw has no foreign keys; dbt tests the
-- relationships). The rows come from the one-time LLM labelling (flavor_pipeline/label/dietary.py) after its gate:
-- `not_compatible` labels always, a rule's `compatible` labels only after its spot check of 100 stratified mains
-- found zero false `compatible`. `unknown` answers are never stored: unknown is the default.
-- dbt (int_dietary_labels -> int_dietary_derived) applies a label only to a status that is still `unknown`.
--
-- public.dish_dietary.status_source gains `llm_draft` (the rating source of those labels) so the app catalog says
-- where each status came from. Nothing else about the app table changes.

create table raw.dietary_llm_labels (
    dish_id        text not null check (dish_id <> ''),
    rule           text not null check (rule in ('shellfish_free', 'egg_free', 'soy_free')),
    status         text not null check (status in ('compatible', 'not_compatible')),
    source         text not null check (source = 'llm_draft'),
    label_version  text not null check (label_version <> ''),
    model          text not null check (model <> ''),
    prompt_version text not null check (prompt_version <> ''),
    _loaded_at     timestamptz not null default now(),
    primary key (dish_id, rule)
);
comment on table raw.dietary_llm_labels is
    'LLM shellfish / egg / soy labels that passed the spot-check gate: not_compatible always, compatible only '
    'after a clean spot check of that rule (staging file dietary_llm_labels.csv).';

alter table public.dish_dietary drop constraint dish_dietary_status_source_check;
alter table public.dish_dietary add constraint dish_dietary_status_source_check
    check (status_source in ('label', 'ingredients', 'implied', 'llm_draft'));
