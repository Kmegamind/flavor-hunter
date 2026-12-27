-- save_homes(place_codes text[]): the one writer of public.user_homes (issue #320; docs/features/05-my-taste.md
-- AC-05-39, AC-05-40).
--
-- Onboarding step 1 and the My Taste Home screen both save the whole list with one call. One call is one
-- transaction, so any error (a refused code, or a failure after the old rows were deleted) leaves the stored rows
-- exactly as they were. The function:
--   * acts on the signed-in user only (auth.uid()); there is no user id parameter, and no signed-in user fails, even
--     for an empty list;
--   * runs as the caller (security invoker), so row level security on user_homes and places still applies, with a
--     fixed empty search_path (every name is schema-qualified);
--   * refuses a null list, a null, malformed (not ^[A-Z]{2}$), duplicate or unknown (not in places.iso2) code with
--     SQLSTATE 22023 (invalid_parameter_value) before writing anything; the app maps 22023 to invalid_input
--     (AC-05-35) and every other error to save_failed;
--   * takes a transaction advisory lock keyed on the user, so two calls for the same user run one after the other
--     and the second one's list is stored in full (never a mix of both, never a position gap);
--   * stores the codes in the given order with position 1..n; an empty list clears the user's homes.
-- Execute is granted to `authenticated` only (revoked from public and anon).
-- Postgres 15 compatible.

create function public.save_homes(place_codes text[])
    returns void
    language plpgsql
    security invoker
    set search_path = ''
as $$
declare
    v_user  uuid := auth.uid();
    v_count integer;
    v_bad   text;
begin
    if v_user is null then
        raise exception 'saving homes needs a signed-in user' using errcode = '42501';
    end if;
    if place_codes is null then
        raise exception 'place_codes must be a list' using errcode = '22023';
    end if;

    v_count := coalesce(pg_catalog.cardinality(place_codes), 0);

    select c into v_bad from pg_catalog.unnest(place_codes) as u (c)
     where c is null or c !~ '^[A-Z]{2}$' limit 1;
    if found then
        raise exception 'not an ISO 3166-1 alpha-2 code: %', coalesce(v_bad, 'null') using errcode = '22023';
    end if;

    if (select count(distinct c) from pg_catalog.unnest(place_codes) as u (c)) <> v_count then
        raise exception 'a home is listed twice' using errcode = '22023';
    end if;

    select c into v_bad from pg_catalog.unnest(place_codes) as u (c)
     where not exists (select 1 from public.places p where p.iso2 = c) limit 1;
    if found then
        raise exception 'unknown place code: %', v_bad using errcode = '22023';
    end if;

    -- One save per user at a time: a second call waits here until the first commits or rolls back.
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('public.save_homes:' || v_user::text, 0));

    delete from public.user_homes where user_id = v_user;
    insert into public.user_homes (user_id, place_code, position)
    select v_user, u.c, u.n::smallint
      from pg_catalog.unnest(place_codes) with ordinality as u (c, n);
end;
$$;

comment on function public.save_homes(text[]) is
    'Replace the signed-in user''s homes with place_codes, in order, position 1..n, in one transaction '
    '(AC-05-39, AC-05-40). Refused codes raise SQLSTATE 22023.';

revoke all on function public.save_homes(text[]) from public, anon, authenticated;
grant execute on function public.save_homes(text[]) to authenticated;
