-- AC-11-49 (#258 round 4): a `relabel_pending` dish has no catalog grammar until #264, so the grammar-body gate
-- exempts it (and only it). Its relabel grammar is in flavour_grammar_relabel, which the gate does not read.
-- passes: assert_flavour_grammar_has_body
update marts.dim_dish set source = 'relabel_pending', flavour_grammar = '{"base": [], "body": [], "accent": []}'
where dish_id = (select min(dish_id) from marts.dim_dish);
