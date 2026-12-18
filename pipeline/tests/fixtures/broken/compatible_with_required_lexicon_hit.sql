-- AC-11-09 [safety]: no status is `compatible` when a required (non-optional) grammar ingredient matches
-- the rule's lexicon. The lexicon evidence says the dish needs pork belly; the mart still says pork-free.
-- fails: assert_no_compatible_with_required_lexicon_hit
update marts.dish_dietary set status = 'compatible' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'pork_free';
insert into intermediate.int_dietary_ingredient_hits (dish_id, origin, grammar_part, position, ingredient, is_optional, rule_key, match_class, matched_terms)
values ((select min(dish_id) from marts.dim_dish), 'grammar', 'body', 1, 'pork belly', false, 'pork', 'definite', array['pork belly']);
