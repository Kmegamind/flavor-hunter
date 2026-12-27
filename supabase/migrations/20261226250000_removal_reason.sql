-- Issue #311: why a My dishes list row (05) was taken off its list (docs/features/11-data-model.md AC-11-58).
--
--   user_dish_lists.removal_reason  'remove'  the user's Remove in My dishes (AC-05-19, AC-05-20, AC-05-17, and the
--                                             Not for me row's "Undo" button, AC-05-21);
--                                   'move'    the dish moved to another list or its star changed (a new answer, a
--                                             list move, the star toggle, onboarding);
--                                   'undo'    the Undo of the answer that wrote the row (AC-04-09).
--                                   null      on a live row. A table check keeps it set exactly when removed_at is set.
--
-- Backfill (before the check): a removed row is 'remove' when the user's ledger_item_removed event for its dish was
-- logged from removed_at to removed_at + 10 s (both ends included); every other removed row is 'move'. Live rows stay
-- null; no row is deleted and no other column changes.
--
-- RLS is unchanged: the existing own-row policies cover the new column. Only remove rows withdraw earlier answers and
-- saves of their dish; the reader that uses the column ships in #253.
-- Postgres 15 compatible: these migrations also run on plain Postgres in the CI pipeline job.

alter table public.user_dish_lists
    add column removal_reason text
        constraint user_dish_lists_removal_reason_value check (removal_reason in ('remove', 'move', 'undo'));

update public.user_dish_lists l
   set removal_reason = case
           when exists (
               select 1
                 from public.app_events e
                where e.event_name = 'ledger_item_removed'
                  and e.user_id = l.user_id
                  and e.props ->> 'dish_id' = l.dish_id
                  and e.server_ts >= l.removed_at
                  and e.server_ts <= l.removed_at + interval '10 seconds'
           ) then 'remove'
           else 'move'
       end
 where l.removed_at is not null;

alter table public.user_dish_lists
    add constraint user_dish_lists_removal_reason_set
        check ((removal_reason is null) = (removed_at is null));

comment on column public.user_dish_lists.removal_reason is
    'Why the row was taken off its list (AC-11-58): remove (the user''s Remove), move (moved to another list or the '
    'star changed), undo (the Undo of the answer that wrote the row); null on a live row.';

comment on table public.user_dish_lists is
    'My dishes lists (05): Liked (crave = the star), Want to eat, Not for me; a removal or move sets removed_at and '
    'removal_reason (remove = the user''s Remove, move = moved to another list or star changed, undo = the Undo of the '
    'answer that wrote the row; AC-11-58). '
    'Old rows from before the shared scale are read into the lists at read time and get no row here (AC-11-48). '
    'fh:user_data reset=delete (Start over deletes the rows).';
