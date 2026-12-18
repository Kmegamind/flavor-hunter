-- AC-11-09 [safety]: an `omit_on_request` allergen status names its hidden-ingredient risk (blank is none).
-- fails: assert_allergen_uncertainty_has_risk_note
update marts.dish_dietary set status = 'omit_on_request', hidden_ingredient_risks = $$  $$ where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'gluten_free';
