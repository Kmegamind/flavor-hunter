-- AC-11-35: a non-shared dish never lists its own place as an inspiration.
-- fails: assert_dim_dish_origin_rules
update marts.dim_dish set inspired_by = array[country_code] where dish_id = (select min(dish_id) from marts.dim_dish where origin_kind = 'fusion');
