-- AC-11-08, AC-07-01: each of the 13 dietary statuses not null.
-- fails: not_null_dish_dietary_status
update marts.dish_dietary set status = null where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'gluten_free';
