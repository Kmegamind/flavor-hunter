-- AC-11-08, AC-11-49 (#258 round 4): the grammar-body gate is not loosened for catalog dishes; an empty body on a
-- `source = catalog` row still stops the run.
-- fails: assert_flavour_grammar_has_body
update marts.dim_dish set flavour_grammar = '{"base": [], "body": [], "accent": []}'
where dish_id = (select min(dish_id) from marts.dim_dish where source = 'catalog');
