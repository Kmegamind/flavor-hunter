-- AC-11-09 [safety]: vegetarian `omit_on_request` is stronger than its prerequisite pork_free `variant_only`.
-- fails: assert_dietary_no_stronger_than_prerequisites
update marts.dish_dietary set status = 'omit_on_request' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'vegetarian';
update marts.dish_dietary set status = 'variant_only' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'pork_free';
