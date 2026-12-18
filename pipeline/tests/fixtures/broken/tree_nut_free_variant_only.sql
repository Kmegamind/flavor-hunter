-- AC-11-09 [safety]: tree_nut_free is never `variant_only`.
-- fails: assert_nut_sesame_never_variant_only
update marts.dish_dietary set status = 'variant_only' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'tree_nut_free';
