-- AC-11-09 [safety]: once shellfish is labelled, its `omit_on_request` needs a risk note like every allergen.
-- fails: assert_allergen_uncertainty_has_risk_note
update marts.dish_dietary set status = 'omit_on_request', labelled_status = $$omit_on_request$$, hidden_ingredient_risks = null where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'shellfish_free';
