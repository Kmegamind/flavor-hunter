-- AC-07-01: exactly one status per rule. One rule row duplicated with another status.
-- fails: assert_dish_dietary_13_rules_per_dish
-- fails: unique_dish_dietary_dish_id_rule
insert into marts.dish_dietary
select dish_id, rule, 'not_compatible', status_source, derived_from, labelled_status, hidden_ingredient_risks
from marts.dish_dietary where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'dairy_free';
