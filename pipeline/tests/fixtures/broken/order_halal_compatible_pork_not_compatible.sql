-- AC-07-07 [safety]: a dish with pork can never be halal `compatible`.
-- fails: assert_dietary_no_stronger_than_prerequisites
-- fails: assert_halal_compatible_needs_pork_compatible
update marts.dish_dietary set status = 'compatible' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'halal';
update marts.dish_dietary set status = 'not_compatible' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'pork_free';
