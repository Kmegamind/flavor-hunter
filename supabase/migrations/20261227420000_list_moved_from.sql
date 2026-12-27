-- The row a Not for me moved off (issue #340; docs/features/11-data-model.md AC-11-58; 02-today.md AC-02-27; PRD
-- rule 4: every signal can be undone in one tap).
--
--   user_dish_lists.moved_from  on a Not for me row written by a Today card: the id of the Liked or Want to eat row of
--                               the same version that it ended as `move`; null on every other row. Undo of that Not
--                               for me row puts back exactly this row (only when it was ended as `move` and no other
--                               row of the version is live), with no time window.
--
-- Same user only: the composite foreign key (moved_from, user_id) -> (id, user_id) means a row can only name a row of
-- its own user, so no user can revive another user's row through moved_from (row level security is unchanged; the
-- foreign key check itself is not limited by it). MATCH SIMPLE: a null moved_from is not checked. When the named row
-- is deleted (account deletion), only moved_from is set to null (column list form, Postgres 15+).
-- Old rows are not changed: moved_from stays null on them.
-- Postgres 15 compatible: these migrations also run on plain Postgres in the CI pipeline job.

alter table public.user_dish_lists
    add constraint user_dish_lists_id_user_key unique (id, user_id);

alter table public.user_dish_lists
    add column moved_from uuid null;

alter table public.user_dish_lists
    add constraint user_dish_lists_moved_from_fkey
        foreign key (moved_from, user_id) references public.user_dish_lists (id, user_id)
        match simple
        on delete set null (moved_from);

create index user_dish_lists_moved_from_idx on public.user_dish_lists (moved_from) where moved_from is not null;

comment on column public.user_dish_lists.moved_from is
    'On a Not for me row written by a Today card (#340, AC-11-58): the id of the same user''s Liked or Want to eat row '
    'of the version that it ended as move; Undo of the Not for me row restores exactly that row. Null on every other row.';
