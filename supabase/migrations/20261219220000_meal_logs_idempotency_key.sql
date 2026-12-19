-- Eat this idempotency key (issue #193; AC-02-23, AC-02-24, AC-06-04: one tap = one meal and at most one stamp).
--
-- The Eat this button sends a fresh random key (a v4 uuid, nothing else inside it: no user id, dish id or time) with
-- each tap and reuses it when that tap is retried. If the server saved the meal but the answer was lost, the retry
-- carries the same key, and the unique index below makes the second insert fail instead of writing a second meal
-- log (and so a second stamp, since public.stamps is a view over meal_logs). The server then reads the stored row
-- and answers with the first result (apps/web/src/server/passport/meal-logs.ts). The database enforces this, not an
-- application check, so two concurrent requests with the same key also leave exactly one row.
--
-- The column is nullable: meal logs written before this migration have no key, and the index ignores null keys.
-- meal_logs keeps its five user-table rules (20261218160000_user_activity_tables.sql): the existing owner-only RLS
-- policies and grants cover the new column, and Start over / account deletion delete the rows as before.
-- Postgres 15 compatible.

alter table public.meal_logs
    add column idempotency_key uuid;

comment on column public.meal_logs.idempotency_key is
    'Random key the client sends with one Eat this tap and reuses on its retries (issue #193); null for meals logged '
    'without one. Unique per user: a repeated key never writes a second meal log.';

create unique index meal_logs_user_idempotency_key_idx
    on public.meal_logs (user_id, idempotency_key)
    where idempotency_key is not null;
