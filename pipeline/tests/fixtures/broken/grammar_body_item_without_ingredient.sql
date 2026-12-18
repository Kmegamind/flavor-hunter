-- AC-11-08: a body item names its ingredient.
-- fails: assert_flavour_grammar_has_body
update marts.dim_dish set flavour_grammar = '{"base": [], "body": [{"prominence": 0.5}], "accent": []}'
where dish_id = (select min(dish_id) from marts.dim_dish);
