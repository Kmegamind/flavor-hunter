-- AC-02-34: a traditional dish keeps its usual card description (no origin blurb).
-- fails: assert_dim_dish_origin_rules
update marts.dim_dish set origin_blurb = 'A blurb.' where dish_id = (select min(dish_id) from marts.dim_dish where origin_kind = 'traditional');
