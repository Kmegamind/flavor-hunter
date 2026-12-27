-- Onboarding step 5 replacement cards (issues #250, #330; docs/features/01-onboarding.md AC-01-24; 12-taste-model.md
-- AC-12-11): a No impression in the onboarding batch does not count toward ONBOARDING_CARDS (10) and draws one
-- replacement card, appended to the open batch, at most ONBOARDING_REPLACEMENTS_MAX (3). So an onboarding batch holds
-- up to 13 cards and its actions sit at positions 1 to 13. A later batch keeps SWIPE_BATCH_SIZE cards (AC-03-30).
--
-- Only the two size checks change; no row needs a change (every stored batch already fits).

alter table public.swipe_batches
    drop constraint swipe_batches_dish_ids_check,
    add constraint swipe_batches_dish_ids_check
        check (cardinality(dish_ids) between 1 and 13 and array_position(dish_ids, null) is null);

alter table public.swipe_actions
    drop constraint swipe_actions_position_check,
    add constraint swipe_actions_position_check check (position between 1 and 13);
