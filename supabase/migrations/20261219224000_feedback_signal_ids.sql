-- "How was it?" answers remember their signals (issues #85, #86; docs/features/04-feedback.md AC-04-09, AC-04-15).
--
-- An answer writes one `feedback` row and one to six `user_signals` rows (Loved it → positive, It was fine →
-- neutral, Not for me → negative plus one scoped signal per reason chip). The toast's Undo must revert exactly those
-- signals, so the feedback row keeps their ids. Undo sets `undone_at` on the feedback row and on each of these signals
-- (signals are never deleted; the profile replay skips undone ones).
--
-- No foreign key per element (Postgres has none for arrays); the ids are written by src/server/feedback/answer.ts
-- from the signals it has just stored for the same user and dish, and row level security limits both tables to the
-- caller's own rows. The table keeps the five user-table rules of 20261218160000_user_activity_tables.sql.
-- Postgres 15 compatible: these migrations also run on plain Postgres in the CI pipeline job.

alter table public.feedback
    add column signal_ids uuid[] not null default '{}'
        check (cardinality(signal_ids) <= 6 and array_position(signal_ids, null) is null);

comment on column public.feedback.signal_ids is
    'The user_signals rows this answer wrote (source feedback); Undo sets undone_at on each of them (AC-04-09).';
