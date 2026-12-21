-- AC-11-35: a shared dish lists at least two places (it never picks a winner).
-- fails: assert_dim_dish_origin_rules
update marts.dim_dish set inspired_by = inspired_by[1:1] where dish_id = (select min(dish_id) from marts.dim_dish where origin_kind = 'shared');
