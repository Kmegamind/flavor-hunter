-- AC-11-49 (#258): a relabel_pending dish whose rules are all unknown, or not_compatible, is allowed (it is hidden).
-- A catalog dish with compatible rules next to it is untouched by the gate.
-- passes: assert_relabel_pending_never_shown
update marts.dim_dish set source = 'relabel_pending' where dish_id = (select min(dish_id) from marts.dim_dish);
update marts.dish_dietary set status = 'unknown' where dish_id = (select min(dish_id) from marts.dim_dish);
update marts.dish_dietary set status = 'not_compatible'
where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'pork_free';
