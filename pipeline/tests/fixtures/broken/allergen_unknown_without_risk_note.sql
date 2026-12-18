-- AC-11-09 [safety]: an `unknown` allergen status names its hidden-ingredient risk.
-- fails: assert_allergen_uncertainty_has_risk_note
update marts.dish_dietary set status = 'unknown', hidden_ingredient_risks = null where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'peanut_free';
