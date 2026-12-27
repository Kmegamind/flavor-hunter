-- Draft expansion rules and per-dish owner approvals of the draft composition (issue #264; docs/features/
-- 11-data-model.md AC-11-55, AC-11-56 [safety], rewritten 2026-12-27, owner decision).
--
-- This migration only ADDS: one raw table and two columns on raw.composition_draft_approvals. It deletes no row;
-- the only values it writes are the two new columns of existing approval rows (backfilled as below). Dietary
-- statuses, allergens, composition, flavour_grammar and hidden_ingredient_risks are untouched.
--
-- raw.draft_expansion_rules: the expansion rules of the draft composition (AC-11-55), one row per trigger, loaded by
-- `flavor-pipeline load` from data/seed/draft_expansion_rules.json (upsert by trigger; a rule is never deleted by a
-- load, so removing one takes a migration).
-- dbt appends each `adds` ingredient to the tier of a draft item whose ingredient matches the trigger; rules only
-- add ingredients, so an expansion can only make a draft status not_compatible, never permissive.
--
-- raw.composition_draft_approvals gains (AC-11-56 Switch):
--   approval_kind  `sheet` (a passed sheet-wide spot check) or `owner_review` (the owner's per-dish `ok` on an
--                  unchanged draft); existing rows are `sheet`.
--   review_id      the sha256 of the sheet or review file the approval came from; existing rows take their
--                  sheet_sha256.
-- The key becomes (dish_id, review_id): approvals are append-only, and a new review adds rows under its own id.
--
-- Like every raw table: no foreign keys, not exposed through the Supabase API, no grants to app roles.
-- Postgres 15 compatible.

------------------------------------------------------------------------------------------------------------------
-- raw.draft_expansion_rules
create table raw.draft_expansion_rules (
    trigger     text primary key check (trigger <> ''),
    adds        text[] not null check (cardinality(adds) > 0 and array_position(adds, null) is null),
    _loaded_at  timestamptz not null default now()
);
comment on table raw.draft_expansion_rules is
    'Expansion rules of the draft composition of relabel_pending dishes (#264, AC-11-55); loaded from '
    'data/seed/draft_expansion_rules.json by flavor-pipeline load.';

------------------------------------------------------------------------------------------------------------------
-- raw.composition_draft_approvals: approval_kind and review_id, key (dish_id, review_id)
alter table raw.composition_draft_approvals
    add column approval_kind text,
    add column review_id     text;

update raw.composition_draft_approvals
   set approval_kind = 'sheet', review_id = sheet_sha256
 where approval_kind is null or review_id is null;

alter table raw.composition_draft_approvals
    alter column approval_kind set not null,
    alter column review_id set not null,
    add constraint composition_draft_approvals_kind_check check (approval_kind in ('sheet', 'owner_review')),
    add constraint composition_draft_approvals_review_id_check check (review_id ~ '^[0-9a-f]{64}$'),
    drop constraint composition_draft_approvals_pkey,
    add constraint composition_draft_approvals_pkey primary key (dish_id, review_id);
