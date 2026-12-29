-- The `wrong` rows of a refused composition review file, kept in the database (issue #390;
-- docs/features/11-data-model.md AC-11-88 [safety]; AC-11-67 Block and AC-11-83 cite it).
--
-- This migration only ADDS: one raw table, its trigger function and its trigger. It changes no existing row; dietary
-- statuses, composition, raw.composition_owner_reviews and raw.composition_draft_approvals are untouched.
--
-- raw.composition_refused_wrongs: one row per data row of a refused review file (an owner review file or the marked
-- current sheet that the gate refuses but can still scan) whose verdict cell, trimmed and lower-cased, is `wrong`.
-- Staged by the spot-check gate in `flavor-pipeline run` / `stage` (staging file composition_refused_wrongs.csv) and
-- appended by `flavor-pipeline load` before the verdicts and approvals, by (dish_id, refused_file_sha256,
-- marked_sha256) with nulls not distinct: a key already there is kept as it is.
--   marked_sha256        the row's hash cell, trimmed and lower-cased, when that is 64 hex characters; null when the
--                        cell is blank or malformed or the file has no hash column ("any hash").
--   refused_file_sha256  the sha256 of the refused file's bytes. Never a review id: this table is not read for the
--                        expected review ids (AC-11-68), and its rows never reach raw.composition_owner_reviews.
--   recorded_at          the gate's run timestamp (the same value the run writes to the verdict rows).
-- A row blocks its dish at marked_sha256 for good; a null-hash row blocks the dish at every hash until
-- raw.composition_owner_reviews holds a row for the dish recorded later (an accepted review since). Blocking means
-- AC-11-67 Block (1) to (4): no approval from the gate, `wrong_fixed` on the next sheet, `load` stops on a staged
-- approval, and dbt stg_catalog__dishes never switches the dish on that hash (also for an approval loaded earlier).
--
-- Append-only: a trigger raises on every update, delete and truncate, so a row, once loaded, can be removed only by
-- a later reviewed migration (which drops or disables the trigger in its own transaction).
--
-- Like every raw table: no foreign keys, not exposed through the Supabase API, no grants to app roles.
-- Postgres 15 compatible (unique nulls not distinct needs Postgres 15).

------------------------------------------------------------------------------------------------------------------
-- raw.composition_refused_wrongs
create table raw.composition_refused_wrongs (
    dish_id              text not null check (btrim(dish_id) <> ''),
    marked_sha256        text check (marked_sha256 ~ '^[0-9a-f]{64}$'),
    refused_file_sha256  text not null check (refused_file_sha256 ~ '^[0-9a-f]{64}$'),
    review_file          text not null check (btrim(review_file) <> ''),
    refusal_reason       text not null check (btrim(refusal_reason) <> ''),
    recorded_at          timestamptz not null,
    source               text not null check (source = 'composition_draft'),
    _loaded_at           timestamptz not null default now(),
    constraint composition_refused_wrongs_key
        unique nulls not distinct (dish_id, refused_file_sha256, marked_sha256)
);
comment on table raw.composition_refused_wrongs is
    'The wrong rows of refused composition review files (#390, AC-11-88); appended by flavor-pipeline load from '
    'composition_refused_wrongs.csv; they block like wrong verdicts; update, delete and truncate raise.';

------------------------------------------------------------------------------------------------------------------
-- append-only: every update, delete and truncate raises
create function raw.composition_refused_wrongs_append_only()
    returns trigger
    language plpgsql
    set search_path = ''
as $$
begin
    raise exception 'raw.composition_refused_wrongs is append-only (AC-11-88): % is not allowed; a row is removed '
                    'only by a reviewed migration', tg_op
        using errcode = 'insufficient_privilege';
end;
$$;

revoke all on function raw.composition_refused_wrongs_append_only() from public;

create trigger composition_refused_wrongs_append_only
    before update or delete or truncate on raw.composition_refused_wrongs
    for each statement execute function raw.composition_refused_wrongs_append_only();
