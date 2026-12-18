-- AC-07-01: every servable dish has exactly one status for each of the 13 rules. One rule row removed.
-- fails: assert_dish_dietary_13_rules_per_dish
delete from marts.dish_dietary where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'peanut_free';
