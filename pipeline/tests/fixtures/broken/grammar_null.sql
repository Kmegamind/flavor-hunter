-- AC-11-08: flavour grammar present.
-- fails: assert_flavour_grammar_has_body
-- fails: not_null_dim_dish_flavour_grammar
update marts.dim_dish set flavour_grammar = null where dish_id = (select min(dish_id) from marts.dim_dish);
