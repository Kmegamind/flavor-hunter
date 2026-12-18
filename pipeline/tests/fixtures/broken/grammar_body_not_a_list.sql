-- AC-11-08: the flavour grammar body is a list of items, not a single object.
-- fails: assert_flavour_grammar_has_body
update marts.dim_dish set flavour_grammar = '{"base": [], "body": {"ingredient": "rice"}, "accent": []}'
where dish_id = (select min(dish_id) from marts.dim_dish);
