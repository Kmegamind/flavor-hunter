-- AC-11-08: flavour grammar has at least one body item.
-- fails: assert_flavour_grammar_has_body
update marts.dim_dish set flavour_grammar = '{"base": [{"ingredient": "garlic"}], "body": [], "accent": []}'
where dish_id = (select min(dish_id) from marts.dim_dish);
