-- A Today card's Not for me list writes, and their Undo, each in one transaction (issue #352; docs/features/02-today.md
-- AC-02-27; 04-feedback.md AC-04-11; 11-data-model.md AC-11-58; 12-taste-model.md AC-12-08; PRD rule 4: every signal
-- can be undone in one tap).
--
--   not_for_me_list(dish_id, version_id) -> (not_for_me_id, moved_from_id)
--       The version's list rows for a Not for me, all or nothing (one function call is one transaction):
--         - the live row is Liked or Want to eat: ends it as `move` and writes a live card-sourced Not for me row with
--           moved_from = that row; answers both ids;
--         - no live row: writes the Not for me row with moved_from null; answers (id, null);
--         - the live row is already Not for me: changes nothing; answers (null, null), so the caller has nothing of its
--           own to roll back (a double tap's second request never undoes the first request's row).
--       A transaction-scoped advisory lock per (caller, version) serializes concurrent calls (double tap, two tabs): the
--       second waits, then sees the first one's Not for me row. The live row is also locked (`for update`), and the
--       insert skips a conflict on the one-live-row index (a live row written by another path meanwhile), so the
--       unique violation never reaches the caller; that call then answers (null, null).
--
--   undo_not_for_me_list(not_for_me_id) -> boolean
--       Ends the caller's live card-sourced Not for me row with that id as `undo` and puts back the row named by its
--       moved_from, only when that row was ended as `move` and no other row of the version is live. True when it
--       ended the row; false, with nothing changed, otherwise (a second call is a no-op).
--
-- Both run as the caller (security invoker), so row level security still limits every read and write to the caller's
-- own rows; the caller comes from auth.uid(). removed_at is never before the row's created_at (table check).
-- Postgres 15 compatible: these migrations also run on plain Postgres in the CI pipeline job.

create function public.not_for_me_list(
    p_dish_id    text,
    p_version_id text
) returns table (not_for_me_id uuid, moved_from_id uuid)
    language plpgsql
    security invoker
    set search_path = ''
as $$
declare
    v_user       uuid := auth.uid();
    v_live_id    uuid;
    v_live_list  text;
    v_live_since timestamptz;
    v_new        uuid;
begin
    if v_user is null then
        raise exception 'not_for_me_list needs a signed-in user' using errcode = '42501';
    end if;

    -- One call per (caller, version) at a time; the second sees the first one's committed rows.
    perform pg_advisory_xact_lock(hashtext('public.not_for_me_list'), hashtext(v_user::text || '/' || p_version_id));

    select l.id, l.list, l.created_at into v_live_id, v_live_list, v_live_since
      from public.user_dish_lists l
     where l.user_id = v_user and l.version_id = p_version_id and l.removed_at is null
       for update;

    if v_live_list = 'not_for_me' then
        return query select null::uuid, null::uuid;
        return;
    end if;

    if v_live_id is not null then
        update public.user_dish_lists
           set removed_at = greatest(now(), v_live_since), removal_reason = 'move'
         where id = v_live_id and user_id = v_user;
    end if;

    insert into public.user_dish_lists (user_id, list, dish_id, version_id, source, moved_from)
    values (v_user, 'not_for_me', p_dish_id, p_version_id, 'card', v_live_id)
    on conflict (user_id, version_id) where removed_at is null do nothing
    returning id into v_new;

    if v_new is null then
        -- Another path wrote a live row of the version meanwhile (only possible when no row was live here): this call
        -- wrote nothing, so it names nothing.
        if v_live_id is not null then
            raise exception 'not_for_me_list: the version got a second live list row' using errcode = '40001';
        end if;
        return query select null::uuid, null::uuid;
        return;
    end if;

    return query select v_new, v_live_id;
end;
$$;
comment on function public.not_for_me_list(text, text) is
    'A Today card''s Not for me list rows in one transaction (#352, AC-02-27, AC-11-58): ends a live Liked or Want to '
    'eat row of the version as move and writes a live card Not for me row with moved_from = it; answers (not_for_me_id, '
    'moved_from_id), or (null, null) when the version is already on Not for me. Runs as the caller.';

revoke all on function public.not_for_me_list(text, text) from public, anon, authenticated;
grant execute on function public.not_for_me_list(text, text) to authenticated;

create function public.undo_not_for_me_list(
    p_not_for_me_id uuid
) returns boolean
    language plpgsql
    security invoker
    set search_path = ''
as $$
declare
    v_user       uuid := auth.uid();
    v_version    text;
    v_id         uuid;
    v_moved_from uuid;
    v_since      timestamptz;
begin
    if v_user is null then
        raise exception 'undo_not_for_me_list needs a signed-in user' using errcode = '42501';
    end if;

    select l.version_id into v_version
      from public.user_dish_lists l
     where l.id = p_not_for_me_id and l.user_id = v_user;
    if v_version is null then
        return false;
    end if;

    -- The same per (caller, version) lock as not_for_me_list: an Undo and a Not for me of the version never interleave.
    perform pg_advisory_xact_lock(hashtext('public.not_for_me_list'), hashtext(v_user::text || '/' || v_version));

    select l.id, l.moved_from, l.created_at into v_id, v_moved_from, v_since
      from public.user_dish_lists l
     where l.id = p_not_for_me_id and l.user_id = v_user and l.list = 'not_for_me' and l.source = 'card'
       and l.removed_at is null
       for update;
    if v_id is null then
        return false;
    end if;

    update public.user_dish_lists
       set removed_at = greatest(now(), v_since), removal_reason = 'undo'
     where id = v_id and user_id = v_user;

    if v_moved_from is not null and not exists (
        select 1 from public.user_dish_lists l
         where l.user_id = v_user and l.version_id = v_version and l.removed_at is null
    ) then
        begin
            update public.user_dish_lists
               set removed_at = null, removal_reason = null
             where id = v_moved_from and user_id = v_user and version_id = v_version
               and removal_reason = 'move' and removed_at is not null;
        exception when unique_violation then
            -- Another row of the version became live meanwhile (written by another path): nothing to put back.
            null;
        end;
    end if;

    return true;
end;
$$;
comment on function public.undo_not_for_me_list(uuid) is
    'Undo of a Today card''s Not for me list rows in one transaction (#352, AC-04-11, AC-11-58): ends the caller''s '
    'live card Not for me row as undo and puts back its moved_from row (only one ended as move, only with no other '
    'live row of the version). True when it ended the row, false (nothing changed) otherwise. Runs as the caller.';

revoke all on function public.undo_not_for_me_list(uuid) from public, anon, authenticated;
grant execute on function public.undo_not_for_me_list(uuid) to authenticated;
