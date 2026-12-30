-- Claude dietary labels for the relabel-era dishes, their spot-check verdicts and the per-rule batch approvals
-- (issue #431; docs/features/11-data-model.md AC-11-107 to AC-11-111 [safety]).
--
-- This migration only ADDS: three raw tables, one trigger function with its triggers, and the value `claude_label`
-- in the public.dish_dietary.status_source check. It changes no existing row: dietary statuses, composition,
-- flavour_grammar and every other raw table are untouched.
--
-- raw.dietary_claude_labels (AC-11-108 Table): one row per (dish_id, rule) of the label delivery, written only by
-- `flavor-pipeline load-claude-labels` (never by `flavor-pipeline load`, which leaves it as it is). A newer delivery
-- replaces the row of the same pair. label_sha256 is the label hash of AC-11-110: sha256 of the UTF-8 JSON array
-- [dish_id, rule, status_a, reason_a, status_b, reason_b, input_sha256, label_version] with no spaces and no ASCII
-- escaping. dbt (int_dietary_claude_labels -> int_dietary_derived) applies a row only under AC-11-107 (a) to (f).
-- Removing a label_version is a later reviewed migration that deletes its rows (AC-11-107 Removal).
--
-- raw.dietary_label_reviews (AC-11-110 Recording): every row the owner marked `ok` or `wrong` on a review file
-- `spot_check_claude_labels*.csv`, staged by the gate in `flavor-pipeline run` / `stage` (staging file
-- dietary_label_reviews.csv) and appended by `flavor-pipeline load` by (dish_id, rule, review_id): a key already
-- there is kept as it is. review_id is the sha256 of the review file. A `wrong` row blocks its batch
-- (label_version, rule) for good (AC-11-110 Block). Append-only: a trigger raises on every update, delete and
-- truncate, so a verdict, once loaded, can be removed only by a later reviewed migration.
--
-- raw.dietary_label_batch_approvals (AC-11-110 Gate): one row per approved batch (label_version, rule) and review
-- file, staged by the gate (dietary_label_batch_approvals.csv) and appended by `flavor-pipeline load` by
-- (label_version, rule, review_id). dbt applies no `compatible` of a batch with a recorded `wrong`, even with an
-- approval row.
--
-- Like every raw table: no foreign keys, not exposed through the Supabase API, no grants to app roles.
-- Postgres 15 compatible.

------------------------------------------------------------------------------------------------------------------
-- raw.dietary_claude_labels
create table raw.dietary_claude_labels (
    dish_id        text not null check (btrim(dish_id) <> ''),
    rule           text not null check (rule in ('vegetarian', 'vegan', 'halal', 'pork_free', 'dairy_free',
                                                 'egg_free', 'fish_free', 'shellfish_free', 'tree_nut_free',
                                                 'peanut_free', 'gluten_free', 'soy_free', 'sesame_free')),
    status_a       text not null check (status_a in ('compatible', 'not_compatible', 'unknown')),
    reason_a       text not null check (char_length(reason_a) between 10 and 240 and btrim(reason_a) <> ''
                                        and reason_a !~ '[\r\n]'),
    status_b       text not null check (status_b in ('compatible', 'not_compatible', 'unknown')),
    reason_b       text not null check (char_length(reason_b) between 10 and 240 and btrim(reason_b) <> ''
                                        and reason_b !~ '[\r\n]'),
    input_sha256   text not null check (input_sha256 ~ '^[0-9a-f]{64}$'),
    label_version  text not null check (btrim(label_version) <> ''),
    label_sha256   text not null check (label_sha256 ~ '^[0-9a-f]{64}$'),
    source         text not null check (source = 'claude_label'),
    _loaded_at     timestamptz not null default now(),
    primary key (dish_id, rule)
);
comment on table raw.dietary_claude_labels is
    'Claude dietary labels (two passes) for the relabel-era dishes (#431, AC-11-108); written only by '
    'flavor-pipeline load-claude-labels; applied by dbt only under AC-11-107 (a) to (f).';

------------------------------------------------------------------------------------------------------------------
-- raw.dietary_label_reviews
create table raw.dietary_label_reviews (
    dish_id        text not null check (btrim(dish_id) <> ''),
    rule           text not null check (rule in ('vegetarian', 'vegan', 'halal', 'pork_free', 'dairy_free',
                                                 'egg_free', 'fish_free', 'shellfish_free', 'tree_nut_free',
                                                 'peanut_free', 'gluten_free', 'soy_free', 'sesame_free')),
    label_version  text not null check (btrim(label_version) <> ''),
    label_sha256   text not null check (label_sha256 ~ '^[0-9a-f]{64}$'),
    verdict        text not null check (verdict in ('ok', 'wrong')),
    review_id      text not null check (review_id ~ '^[0-9a-f]{64}$'),
    review_file    text not null check (btrim(review_file) <> ''),
    recorded_at    timestamptz not null,
    source         text not null check (source = 'claude_label'),
    _loaded_at     timestamptz not null default now(),
    primary key (dish_id, rule, review_id)
);
comment on table raw.dietary_label_reviews is
    'The owner''s verdicts (ok or wrong) on the Claude label spot-check sheet (#431, AC-11-110); appended by '
    'flavor-pipeline load from dietary_label_reviews.csv; update, delete and truncate raise.';

create function raw.dietary_label_reviews_append_only()
    returns trigger
    language plpgsql
    set search_path = ''
as $$
begin
    raise exception 'raw.dietary_label_reviews is append-only (AC-11-110): % is not allowed; a verdict is removed '
                    'only by a reviewed migration', tg_op
        using errcode = 'insufficient_privilege';
end;
$$;

revoke all on function raw.dietary_label_reviews_append_only() from public;

create trigger dietary_label_reviews_append_only
    before update or delete or truncate on raw.dietary_label_reviews
    for each statement execute function raw.dietary_label_reviews_append_only();

------------------------------------------------------------------------------------------------------------------
-- raw.dietary_label_batch_approvals
create table raw.dietary_label_batch_approvals (
    label_version  text not null check (btrim(label_version) <> ''),
    rule           text not null check (rule in ('vegetarian', 'vegan', 'halal', 'pork_free', 'dairy_free',
                                                 'egg_free', 'fish_free', 'shellfish_free', 'tree_nut_free',
                                                 'peanut_free', 'gluten_free', 'soy_free', 'sesame_free')),
    review_id      text not null check (review_id ~ '^[0-9a-f]{64}$'),
    n_checked      integer not null check (n_checked > 0),
    approved_at    timestamptz not null,
    _loaded_at     timestamptz not null default now(),
    primary key (label_version, rule, review_id)
);
comment on table raw.dietary_label_batch_approvals is
    'Approved Claude label batches (label_version, rule) per review file (#431, AC-11-110 Gate); appended by '
    'flavor-pipeline load from dietary_label_batch_approvals.csv.';

------------------------------------------------------------------------------------------------------------------
-- public.dish_dietary.status_source gains `claude_label` (AC-11-107 Removal); the old values stay
alter table public.dish_dietary drop constraint dish_dietary_status_source_check;
alter table public.dish_dietary add constraint dish_dietary_status_source_check
    check (status_source in ('label', 'ingredients', 'implied', 'llm_draft', 'claude_label'));
