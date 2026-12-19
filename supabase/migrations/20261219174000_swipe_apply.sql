-- Swipe batch apply in one transaction (issue #72; docs/features/03-swipe.md AC-03-14, AC-03-17).
--
-- The tables exist (20261218160000_user_activity_tables.sql). This migration adds only what the Data API cannot do
-- in a single request:
--
--   apply_swipe_batch(batch, signals, snapshot, engine_version)
--       Marks the batch applied, stores the batch's swipe signals and the new profile snapshot, all or nothing
--       (one function call is one transaction). It runs as the caller (security invoker), so row level security
--       still limits every read and write to the caller's own rows. It refuses a batch with a card not swiped,
--       and returns null when the batch was already applied (a second request lost the race).
--
--   swipe_actions_batch_open (trigger)
--       A swipe action can be recorded or undone only while its batch is in progress: Undo cannot reach into an
--       applied batch (AC-03-14), even when an undo and the apply run at the same moment. The trigger takes a share
--       lock on the batch row; apply takes a row lock by updating it, so the two wait for each other.
--
-- Postgres 15 compatible: these migrations also run on plain Postgres in the CI pipeline job (auth.uid() comes from
-- 20261218090000_auth_stub_for_plain_postgres.sql there).

create function public.swipe_actions_batch_open() returns trigger
    language plpgsql
    set search_path = ''
as $$
declare
    v_completed_at timestamptz;
begin
    -- A batch this row cannot see (missing, or another user's) is left to the foreign key and row level security,
    -- which refuse the row with their own errors.
    select b.completed_at into v_completed_at
      from public.swipe_batches b
     where b.id = new.batch_id and b.user_id = new.user_id
       for share;
    if found and v_completed_at is not null then
        raise exception 'swipe batch % is already applied', new.batch_id
            using errcode = '55000', hint = 'An applied batch cannot change; corrections go through the ledger.';
    end if;
    return new;
end;
$$;
revoke all on function public.swipe_actions_batch_open() from public, anon, authenticated;

create trigger swipe_actions_batch_open
    before insert or update on public.swipe_actions
    for each row execute function public.swipe_actions_batch_open();

create function public.apply_swipe_batch(
    p_batch_id       uuid,
    p_signals        jsonb,
    p_snapshot       jsonb,
    p_engine_version text
) returns uuid
    language plpgsql
    security invoker
    set search_path = ''
as $$
declare
    v_user     uuid := auth.uid();
    v_cards    integer;
    v_swiped   integer;
    v_snapshot uuid;
begin
    if v_user is null then
        raise exception 'apply_swipe_batch needs a signed-in user' using errcode = '42501';
    end if;
    if jsonb_typeof(p_signals) is distinct from 'array' then
        raise exception 'apply_swipe_batch: signals must be a JSON array' using errcode = '22023';
    end if;

    -- Marking the batch applied first takes its row lock: a concurrent apply or swipe waits, then sees it applied.
    update public.swipe_batches
       set completed_at = now()
     where id = p_batch_id and user_id = v_user and completed_at is null
    returning cardinality(dish_ids) into v_cards;
    if not found then
        return null;
    end if;

    select count(*) into v_swiped
      from public.swipe_actions
     where batch_id = p_batch_id and user_id = v_user and undone_at is null;
    if v_swiped <> v_cards then
        raise exception 'swipe batch % has % of % cards swiped', p_batch_id, v_swiped, v_cards using errcode = '22023';
    end if;

    -- A finished batch only ever adds plain positive or negative signals (src/engine/swipe/apply.ts).
    if exists (
        select 1 from jsonb_array_elements(p_signals) s
         where s ->> 'kind' not in ('positive', 'negative') or s ->> 'source' not in ('swipe', 'card')
    ) then
        raise exception 'apply_swipe_batch: a swipe batch adds only positive or negative swipe/card signals'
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
comment on function public.apply_swipe_batch(uuid, jsonb, jsonb, text) is
    'Applies a fully swiped Swipe batch in one transaction: completed_at, swipe signals and the new profile snapshot '
    '(03-swipe.md AC-03-17). Runs as the caller; returns the snapshot id, or null if the batch was already applied.';

revoke all on function public.apply_swipe_batch(uuid, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function public.apply_swipe_batch(uuid, jsonb, jsonb, text) to authenticated;
