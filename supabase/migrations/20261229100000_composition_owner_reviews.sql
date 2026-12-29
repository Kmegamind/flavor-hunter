-- The owner's composition verdicts, kept in the database (issue #334; docs/features/11-data-model.md AC-11-67,
-- AC-11-68, AC-11-69 [safety]).
--
-- This migration only ADDS: one raw table, its trigger function and its trigger. It changes no existing row; dietary
-- statuses, allergens, composition, flavour_grammar, hidden_ingredient_risks and raw.composition_draft_approvals are
-- untouched.
--
-- raw.composition_owner_reviews: every row the owner marked `ok` or `wrong` in a composition review file
-- (`spot_check_composition_owner_reviewed_*.csv`) or in the marked current sheet (`spot_check_composition.csv`),
-- staged by the spot-check gate in `flavor-pipeline run` / `stage` (staging file composition_owner_reviews.csv) and
-- appended by `flavor-pipeline load` before the approvals, by (dish_id, review_id): a key already there is kept as it
-- is. review_id is the sha256 of the file the verdict was read from (the same id as
-- raw.composition_draft_approvals.review_id); recorded_at is when the gate first read the verdict. A `wrong` row
-- blocks every approval of that dish at that draft_sha256 (gate, sheet, load, and dbt stg_catalog__dishes), whether
-- or not the review file is still in the draft folder; a review file the table knows that is missing from the folder
-- stops the gate (AC-11-68).
--
-- Append-only: a trigger raises on every update, delete and truncate, so a verdict, once loaded, can be removed only
-- by a later reviewed migration (which drops or disables the trigger in its own transaction).
--
-- Like every raw table: no foreign keys, not exposed through the Supabase API, no grants to app roles.
-- Postgres 15 compatible.

------------------------------------------------------------------------------------------------------------------
-- raw.composition_owner_reviews
create table raw.composition_owner_reviews (
    dish_id       text not null check (dish_id <> ''),
    draft_sha256  text not null check (draft_sha256 ~ '^[0-9a-f]{64}$'),
    verdict       text not null check (verdict in ('ok', 'wrong')),
    review_id     text not null check (review_id ~ '^[0-9a-f]{64}$'),
    review_file   text not null check (btrim(review_file) <> ''),
    recorded_at   timestamptz not null,
    source        text not null check (source = 'composition_draft'),
    _loaded_at    timestamptz not null default now(),
    primary key (dish_id, review_id)
);
comment on table raw.composition_owner_reviews is
    'The owner''s composition verdicts (ok or wrong) per review file (#334, AC-11-67); appended by flavor-pipeline '
    'load from composition_owner_reviews.csv; update, delete and truncate raise.';

------------------------------------------------------------------------------------------------------------------
-- append-only: every update, delete and truncate raises
create function raw.composition_owner_reviews_append_only()
    returns trigger
    language plpgsql
    set search_path = ''
as $$
begin
    raise exception 'raw.composition_owner_reviews is append-only (AC-11-67): % is not allowed; a verdict is removed '
                    'only by a reviewed migration', tg_op
        using errcode = 'insufficient_privilege';
end;
$$;

revoke all on function raw.composition_owner_reviews_append_only() from public;

create trigger composition_owner_reviews_append_only
    before update or delete or truncate on raw.composition_owner_reviews
    for each statement execute function raw.composition_owner_reviews_append_only();
