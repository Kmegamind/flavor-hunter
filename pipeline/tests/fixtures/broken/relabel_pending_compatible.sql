-- AC-11-49 [safety] (#258): a relabel_pending dish with one rule compatible (e.g. an LLM label with nothing behind it).
-- fails: assert_relabel_pending_never_shown
update marts.dim_dish set source = 'relabel_pending' where dish_id = (select min(dish_id) from marts.dim_dish);
update marts.dish_dietary set status = 'unknown' where dish_id = (select min(dish_id) from marts.dim_dish);
update marts.dish_dietary set status = 'compatible'
where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'shellfish_free';
