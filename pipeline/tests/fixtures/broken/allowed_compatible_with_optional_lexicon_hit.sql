-- AC-11-09: an optional ingredient is a variant, not a contradiction: `compatible` stays allowed.
-- passes: assert_no_compatible_with_required_lexicon_hit
update marts.dish_dietary set status = 'compatible' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'pork_free';
insert into intermediate.int_dietary_ingredient_hits (dish_id, origin, grammar_part, position, ingredient, is_optional, rule_key, match_class, matched_terms)
values ((select min(dish_id) from marts.dim_dish), 'grammar', 'body', 1, 'pork belly', true, 'pork', 'definite', array['pork belly']);
