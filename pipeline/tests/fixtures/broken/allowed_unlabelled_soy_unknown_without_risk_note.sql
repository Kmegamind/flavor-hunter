-- AC-11-09: shellfish, egg and soy are `unknown` for every dish until labelling starts (2026-12-17
-- decision); unlabelled, they need no note (unknown is hidden anyway). Non-allergen rules never need one.
-- passes: assert_allergen_uncertainty_has_risk_note
update marts.dish_dietary set status = 'unknown', labelled_status = $$unknown$$, status_source = $$label$$, hidden_ingredient_risks = null where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'soy_free';
update marts.dish_dietary set status = 'unknown', hidden_ingredient_risks = null where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'vegetarian';
