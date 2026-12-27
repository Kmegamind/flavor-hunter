-- "Done" on the Swipe batch recap applies the final answers in one transaction (issue #249; docs/features/03-swipe.md
-- AC-03-17, AC-03-33, AC-03-34, open questions 5 and 6; 12-taste-model.md AC-12-05, AC-12-08).
--
--   finish_swipe_batch(batch, signals, snapshot, engine_version, final)
--       Everything apply_swipe_batch (20261219174000_swipe_apply.sql) does, plus the recap's final answers, all or
--       nothing (one function call is one transaction). `final` holds one entry per card:
--         { position, action, reasons, want_to_eat, skip_terms: [{ term, ingredient }], version_choice: { concept_id,
--           version_id } | null }
--       and, in this order:
--         1. takes the batch's row lock (a concurrent swipe, undo or Done waits, then sees it applied);
--         2. refuses a batch with a card not answered;
--         3. moves each card's answer to its final pile and chips (a pile move replaces the answer, AC-03-33); an
--            "I'm eating this now" card can neither change nor be changed into (03 open question 5);
--         4. a card with a version pick ("Not the version I know", AC-12-05) keeps no answer: its row is undone and the
--            pick is stored in user_version_choices (AC-11-54);
--         5. "+ Want to eat" adds one Want to eat list row (source `swipe`, AC-03-34); a dish already on a live list
--            keeps that entry (one live list per version, AC-12-08);
--         6. a confirmed ingredient pick joins user_skip_terms (03 open question 6, AC-12-32); a term already there
--            stays one row;
--         7. marks the batch applied and stores the signals and the snapshot, as apply_swipe_batch does.
--       It runs as the caller (security invoker), so row level security still limits every read and write to the
--       caller's own rows, and the table checks (swipe_actions_reasons_check: chips only on a Wouldn't order) hold.
--       Returns the snapshot id, or null when the batch was already applied (a second Done lost the race).
--
-- apply_swipe_batch stays for a tab that still runs the code before this one; the app calls finish_swipe_batch.
-- Postgres 15 compatible: these migrations also run on plain Postgres in the CI pipeline job.

create function public.finish_swipe_batch(
    p_batch_id       uuid,
    p_signals        jsonb,
    p_snapshot       jsonb,
    p_engine_version text,
    p_final          jsonb
) returns uuid
    language plpgsql
    security invoker
    set search_path = ''
as $$
-- `final` is read with jsonb_to_recordset in each statement below (no temporary table: the caller needs no TEMP right).
declare
    v_user     uuid := auth.uid();
    v_cards    integer;
    v_swiped   integer;
    v_snapshot uuid;
begin
    if v_user is null then
        raise exception 'finish_swipe_batch needs a signed-in user' using errcode = '42501';
    end if;
    if jsonb_typeof(p_signals) is distinct from 'array' or jsonb_typeof(p_final) is distinct from 'array' then
        raise exception 'finish_swipe_batch: signals and final must be JSON arrays' using errcode = '22023';
    end if;

    -- The row lock first: a concurrent Done, swipe or undo waits, then sees the batch applied.
    select cardinality(b.dish_ids) into v_cards
      from public.swipe_batches b
     where b.id = p_batch_id and b.user_id = v_user and b.completed_at is null
       for update;
    if not found then
        return null;
    end if;

    select count(*) into v_swiped
      from public.swipe_actions
     where batch_id = p_batch_id and user_id = v_user and undone_at is null;
    if v_swiped <> v_cards then
        raise exception 'swipe batch % has % of % cards answered', p_batch_id, v_swiped, v_cards using errcode = '22023';
    end if;

    -- An "I'm eating this now" card is not in the recap: it keeps its answer, and no card becomes one.
    if exists (
        select 1
          from jsonb_to_recordset(p_final) as f(position smallint, action text, reasons text[], want_to_eat boolean, skip_terms jsonb, version_choice jsonb)
          join public.swipe_actions a
            on a.batch_id = p_batch_id and a.user_id = v_user and a.undone_at is null and a.position = f.position
         where (a.action = 'eat') <> (f.action = 'eat')
    ) then
        raise exception 'finish_swipe_batch: an eat card cannot be moved' using errcode = '22023';
    end if;
    if exists (
        select 1 from jsonb_to_recordset(p_final) as f(position smallint, action text, reasons text[], want_to_eat boolean, skip_terms jsonb, version_choice jsonb)
         where not exists (
             select 1 from public.swipe_actions a
              where a.batch_id = p_batch_id and a.user_id = v_user and a.undone_at is null and a.position = f.position
         )
    ) then
        raise exception 'finish_swipe_batch: a final answer names a card that is not answered' using errcode = '22023';
    end if;

    -- The final pile and chips of every card (AC-03-33, AC-03-34).
    update public.swipe_actions a
       set action = f.action, reasons = coalesce(f.reasons, '{}')
      from jsonb_to_recordset(p_final) as f(position smallint, action text, reasons text[], want_to_eat boolean, skip_terms jsonb, version_choice jsonb)
     where a.batch_id = p_batch_id and a.user_id = v_user and a.undone_at is null and a.position = f.position
       and (a.action is distinct from f.action or a.reasons is distinct from coalesce(f.reasons, '{}'));

    -- "+ Want to eat" (AC-03-34): one Want to eat entry, no taste weight.
    insert into public.user_dish_lists (user_id, list, dish_id, version_id, source)
    select v_user, 'want_to_eat', a.dish_id, coalesce(a.version_id, a.dish_id), 'swipe'
      from jsonb_to_recordset(p_final) as f(position smallint, action text, reasons text[], want_to_eat boolean, skip_terms jsonb, version_choice jsonb)
      join public.swipe_actions a
        on a.batch_id = p_batch_id and a.user_id = v_user and a.undone_at is null and a.position = f.position
     where coalesce(f.want_to_eat, false) and f.action = 'no_impression'
    on conflict (user_id, version_id) where removed_at is null do nothing;

    -- A confirmed ingredient pick (03 open question 6): only with "Has something I don't eat" still on.
    insert into public.user_skip_terms (user_id, term)
    select distinct v_user, t ->> 'term'
      from jsonb_to_recordset(p_final) as f(position smallint, action text, reasons text[], want_to_eat boolean, skip_terms jsonb, version_choice jsonb)
     cross join lateral jsonb_array_elements(coalesce(f.skip_terms, '[]'::jsonb)) t
     where 'has_avoided' = any (coalesce(f.reasons, '{}'))
    on conflict (user_id, term) do nothing;

    -- A version pick (AC-12-05): the version choice is stored and the card keeps no answer.
    insert into public.user_version_choices (user_id, concept_id, version_id)
    select v_user, f.version_choice ->> 'concept_id', f.version_choice ->> 'version_id'
      from jsonb_to_recordset(p_final) as f(position smallint, action text, reasons text[], want_to_eat boolean, skip_terms jsonb, version_choice jsonb)
     where jsonb_typeof(f.version_choice) = 'object' and 'other_version' = any (coalesce(f.reasons, '{}'));
    update public.swipe_actions a
       set undone_at = now()
      from jsonb_to_recordset(p_final) as f(position smallint, action text, reasons text[], want_to_eat boolean, skip_terms jsonb, version_choice jsonb)
     where a.batch_id = p_batch_id and a.user_id = v_user and a.undone_at is null and a.position = f.position
       and jsonb_typeof(f.version_choice) = 'object' and 'other_version' = any (coalesce(f.reasons, '{}'));

    update public.swipe_batches set completed_at = now() where id = p_batch_id and user_id = v_user;

    -- A finished batch only ever adds plain positive or negative signals (src/engine/swipe/apply.ts).
    if exists (
        select 1 from jsonb_array_elements(p_signals) s
         where s ->> 'kind' not in ('positive', 'negative') or s ->> 'source' not in ('swipe', 'card')
    ) then
        raise exception 'finish_swipe_batch: a swipe batch adds only positive or negative swipe/card signals'
            using errcode = '22023';
    end if;

    insert into public.user_signals (id, user_id, kind, dish_id, source, created_at)
    select (s ->> 'id')::uuid, v_user, s ->> 'kind', s ->> 'dish_id', s ->> 'source', (s ->> 'created_at')::timestamptz
      from jsonb_array_elements(p_signals) s;

    insert into public.taste_profile_snapshots (user_id, engine_version, trigger, snapshot)
    values (v_user, p_engine_version, 'swipe', p_snapshot)
    returning id into v_snapshot;

    return v_snapshot;
end;
$$;
comment on function public.finish_swipe_batch(uuid, jsonb, jsonb, text, jsonb) is
    'Done on the Swipe batch recap: writes the final answers (pile moves, chips, + Want to eat, skip terms, version '
    'picks), completed_at, swipe signals and the profile snapshot in one transaction (03-swipe.md AC-03-17, '
    'AC-03-33, AC-03-34). Runs as the caller; returns the snapshot id, or null if the batch was already applied.';

revoke all on function public.finish_swipe_batch(uuid, jsonb, jsonb, text, jsonb) from public, anon, authenticated;
grant execute on function public.finish_swipe_batch(uuid, jsonb, jsonb, text, jsonb) to authenticated;
