-- AC-11-35: a traditional dish has no inspired-by places.
-- fails: assert_dim_dish_origin_rules
update marts.dim_dish set inspired_by = '{CN}' where dish_id = (select min(dish_id) from marts.dim_dish where origin_kind = 'traditional');
