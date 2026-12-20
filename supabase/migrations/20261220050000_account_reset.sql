-- Start over and Delete account (issues #105, #106; docs/features/09-account-privacy.md AC-09-11 to AC-09-15,
-- docs/features/06-passport.md AC-06-16).
--
-- Both operations find the user tables from the catalog instead of a hand-kept list, so a table added later is
-- handled (or refused) without editing this file. A user table is any table outside the auth schema with a foreign
-- key to auth.users; each carries the `fh:user_data reset=delete|keep` comment that the five user-table rules
-- (header of 20261218090100_profiles.sql) require:
--
--   account_user_tables()            every user table with its reset tag, children before the tables they point
--                                    at (so deletes never trip a foreign key). Refuses a table without a tag or
--                                    without user_id, so no user table can be skipped silently.
--
--   start_over()                     AC-09-12. One call is one transaction, as the signed-in user (auth.uid()):
--                                    deletes the user's rows in every `reset=delete` table (answers, rules, skips,
--                                    heat, signals, swipe batches, snapshots, Today sessions and swaps, meal logs
--                                    and with them the Passport stamps, feedback, cached AI reasons and recipes,
--                                    reason reports); keeps the profile row and display_name and resets every other
--                                    profile column to its default (onboarding back to step 1); keeps the
--                                    `reset=keep` history tables app_events and ai_calls. A `reset=keep` table it
--                                    does not know makes it fail, so a new one needs a decision here first.
--                                    Returns the days since sign-up for the `start_over_confirmed` event.
--
--   delete_account(user_id)          AC-09-14, AC-09-15. Server only (service_role). Step 1, kept even if step 2
--                                    fails: record a deletion job, block the account (banned in Supabase Auth, all
--                                    sessions ended). Step 2, all or nothing: delete the user's rows in every user
--                                    table, add one anonymous `account_deleted` count, delete the auth user and the
--                                    job. A failure in step 2 rolls step 2 back, stores the error on the job and
--                                    returns 'failed'; the job stays for retry_account_deletions().
--
--   retry_account_deletions()        Retries every pending job (server only).
--
--   deletion_jobs, account_deletions Server-only tables (`fh:server_only`: RLS on, no policies, no client grants).
--                                    Neither has a user_id column: a job outlives nothing (step 2 deletes it with
--                                    the user) and the counter holds no id at all.
--
-- Security definer functions run as their owner and set an empty search_path, so every name is schema-qualified.
-- Postgres 15 compatible: on plain Postgres (CI pipeline job) the functions are created but never called (the
-- auth stub has no sessions or bans).

------------------------------------------------------------------------------------------------------------------
-- deletion_jobs: one row per account whose deletion has started and not yet finished.
create table public.deletion_jobs (
    -- the auth.users id being deleted; no foreign key, so the job survives a half-finished deletion
    account_id      uuid primary key,
    requested_at    timestamptz not null default now(),
    -- how many times step 2 has run for this account
    attempts        integer not null default 0 check (attempts >= 0),
    last_attempt_at timestamptz,
    -- the database error of the last failed attempt, for the owner
    last_error      text check (last_error is null or char_length(last_error) <= 500)
);
comment on table public.deletion_jobs is
    'Account deletions started but not finished (AC-09-15): the account is blocked while a row exists. '
    'fh:server_only (RLS on, no policies, no client privileges: only delete_account() and the server use it).';

alter table public.deletion_jobs enable row level security;
revoke all on public.deletion_jobs from anon, authenticated;

------------------------------------------------------------------------------------------------------------------
-- account_deletions: the anonymous `account_deleted` counter (feature 09 analytics: no user id).
create table public.account_deletions (
    id                bigint generated always as identity primary key,
    -- the day only, so a row cannot be matched to a sign-in time
    deleted_on        date not null default current_date,
    days_since_signup integer check (days_since_signup is null or days_since_signup >= 0)
);
comment on table public.account_deletions is
    'One row per deleted account: the anonymous account_deleted event (no user id, no email). '
    'fh:server_only (RLS on, no policies, no client privileges).';

alter table public.account_deletions enable row level security;
revoke all on public.account_deletions from anon, authenticated;

------------------------------------------------------------------------------------------------------------------
create function public.account_user_tables()
    returns table (table_name regclass, reset text)
    language plpgsql
    stable
    security definer
    set search_path = ''
as $$
declare
    v_tables    regclass[];
    v_ordered   regclass[] := '{}';
    v_table     regclass;
    v_progress  boolean;
    v_bad       text;
begin
    select array_agg(distinct k.conrelid)
      into v_tables
      from pg_catalog.pg_constraint k
      join pg_catalog.pg_class c on c.oid = k.conrelid
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where k.contype = 'f'
       and k.confrelid = 'auth.users'::regclass
       and n.nspname <> 'auth';

    -- Every table that points at an account must say what Start over does with it, and key its rows by user_id.
    select string_agg(t::text, ', ' order by t::text)
      into v_bad
      from unnest(coalesce(v_tables, '{}')) as t
     where coalesce(pg_catalog.obj_description(t, 'pg_class'), '') !~ '\mfh:user_data reset=(delete|keep)\M'
        or not exists (select 1 from pg_catalog.pg_attribute a
                        where a.attrelid = t and a.attname = 'user_id' and not a.attisdropped);
    if v_bad is not null then
        raise exception 'user tables without a user_id column or an fh:user_data reset tag: %', v_bad
            using errcode = '55000', hint = 'Follow the five user-table rules in 20261218090100_profiles.sql.';
    end if;

    -- Children first: a table goes once no remaining table has a foreign key to it.
    while coalesce(cardinality(v_tables), 0) > 0 loop
        v_progress := false;
        foreach v_table in array v_tables loop
            if not exists (select 1 from pg_catalog.pg_constraint k
                            where k.contype = 'f' and k.confrelid = v_table
                              and k.conrelid <> v_table and k.conrelid = any (v_tables)) then
                v_ordered := v_ordered || v_table;
                v_tables := array_remove(v_tables, v_table);
                v_progress := true;
            end if;
        end loop;
        if not v_progress then
            raise exception 'user tables point at each other in a cycle: %', v_tables using errcode = '55000';
        end if;
    end loop;

    return query
        select t.tbl,
               substring(pg_catalog.obj_description(t.tbl, 'pg_class') from 'fh:user_data reset=(delete|keep)')
          from unnest(v_ordered) with ordinality as t (tbl, ord)
         order by t.ord;
end;
$$;
comment on function public.account_user_tables() is
    'Every user table with its fh:user_data reset tag, children first. Raises for an untagged user table.';
revoke all on function public.account_user_tables() from public, anon, authenticated;

------------------------------------------------------------------------------------------------------------------
create function public.start_over()
    returns integer
    language plpgsql
    security definer
    set search_path = ''
as $$
declare
    v_user    uuid := auth.uid();
    v_table   regclass;
    v_reset   text;
    v_columns text;
    v_days    integer;
begin
    if v_user is null then
        raise exception 'start over needs a signed-in user' using errcode = '42501';
    end if;

    for v_table, v_reset in select a.table_name, a.reset from public.account_user_tables() a loop
        if v_reset = 'delete' then
            execute format('delete from %s where user_id = $1', v_table) using v_user;
        elsif v_table = 'public.profiles'::regclass then
            -- Keep the row, user_id, display_name and created_at; every other column goes back to its default,
            -- including columns added later (onboarding step, badge, Today mode, ...).
            select string_agg(format('%I = default', a.attname), ', ' order by a.attnum)
              into v_columns
              from pg_catalog.pg_attribute a
             where a.attrelid = v_table and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
               and a.attname not in ('user_id', 'display_name', 'created_at');
            if v_columns is not null then
                execute format('update %s set %s where user_id = $1', v_table, v_columns) using v_user;
            end if;
        elsif v_table in ('public.app_events'::regclass, 'public.ai_calls'::regclass) then
            null; -- history: product events and AI call records stay until the account is deleted
        else
            raise exception 'start over does not know what to reset in %', v_table
                using errcode = '55000', hint = 'Handle the reset=keep table in public.start_over().';
        end if;
    end loop;

    select greatest(0, (current_date - u.created_at::date))::integer into v_days
      from auth.users u where u.id = v_user;
    return v_days;
end;
$$;
comment on function public.start_over() is
    'Start over (AC-09-12) for the signed-in user: deletes every reset=delete row, resets the profile, keeps history.';
revoke all on function public.start_over() from public, anon, authenticated;
grant execute on function public.start_over() to authenticated;

------------------------------------------------------------------------------------------------------------------
create function public.delete_account(p_user_id uuid)
    returns text
    language plpgsql
    security definer
    set search_path = ''
as $$
declare
    v_table regclass;
    v_days  integer;
begin
    if p_user_id is null then
        raise exception 'delete_account needs a user id' using errcode = '22004';
    end if;
    if not exists (select 1 from auth.users u where u.id = p_user_id) then
        delete from public.deletion_jobs j where j.account_id = p_user_id;
        return 'not_found';
    end if;

    -- Step 1 (stays even when step 2 fails): record the job and block the account until it is gone.
    insert into public.deletion_jobs as j (account_id, attempts, last_attempt_at)
    values (p_user_id, 1, now())
    on conflict (account_id) do update set attempts = j.attempts + 1, last_attempt_at = now();
    update auth.users u set banned_until = now() + interval '100 years' where u.id = p_user_id;
    delete from auth.sessions s where s.user_id = p_user_id;

    -- Step 2, all or nothing.
    begin
        select greatest(0, (current_date - u.created_at::date))::integer into v_days
          from auth.users u where u.id = p_user_id;
        for v_table in select a.table_name from public.account_user_tables() a loop
            execute format('delete from %s where user_id = $1', v_table) using p_user_id;
        end loop;
        insert into public.account_deletions (days_since_signup) values (v_days);
        delete from auth.users u where u.id = p_user_id;
        delete from public.deletion_jobs j where j.account_id = p_user_id;
        return 'deleted';
    exception when others then
        update public.deletion_jobs j set last_error = left(sqlerrm, 500) where j.account_id = p_user_id;
        raise warning 'account deletion failed (attempt kept in public.deletion_jobs): %', sqlerrm;
        return 'failed';
    end;
end;
$$;
comment on function public.delete_account(uuid) is
    'Delete account (AC-09-14, AC-09-15): blocks the account, then deletes every user row and the auth user. '
    'Returns deleted, failed (job kept for retry) or not_found.';
revoke all on function public.delete_account(uuid) from public, anon, authenticated;
grant execute on function public.delete_account(uuid) to service_role;

------------------------------------------------------------------------------------------------------------------
create function public.retry_account_deletions()
    returns table (account_id uuid, outcome text)
    language plpgsql
    security definer
    set search_path = ''
as $$
declare
    v_id uuid;
begin
    for v_id in select j.account_id from public.deletion_jobs j order by j.requested_at loop
        account_id := v_id;
        outcome := public.delete_account(v_id);
        return next;
    end loop;
end;
$$;
comment on function public.retry_account_deletions() is
    'Retries every unfinished account deletion (AC-09-15); returns one outcome per job.';
revoke all on function public.retry_account_deletions() from public, anon, authenticated;
grant execute on function public.retry_account_deletions() to service_role;
