-- AC-11-08: dish_id not null.
-- fails: not_null_dim_dish_dish_id
update marts.dim_dish set dish_id = null where dish_id = (select min(dish_id) from marts.dim_dish);
