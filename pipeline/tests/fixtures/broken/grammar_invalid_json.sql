-- AC-11-08: flavour grammar is valid JSON. The column turned into text holding a cut-off document.
-- errors: assert_flavour_grammar_has_body
alter table marts.dim_dish alter column flavour_grammar type text using flavour_grammar::text;
update marts.dim_dish set flavour_grammar = '{"base": [], "body": [{"ingredient": "rice"' where dish_id = (select min(dish_id) from marts.dim_dish);
