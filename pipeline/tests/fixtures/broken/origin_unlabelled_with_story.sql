-- AC-11-35: a dish with no origin kind has no inspired-by places, story or blurb.
-- fails: assert_dim_dish_origin_rules
update marts.dim_dish set origin_story = 'A story.' where dish_id = (select min(dish_id) from marts.dim_dish where origin_kind is null);
