-- AC-11-09, AC-07-07 [safety]: halal `compatible` while pork is only `omit_on_request`.
-- fails: assert_dietary_no_stronger_than_prerequisites
-- fails: assert_halal_compatible_needs_pork_compatible
update marts.dish_dietary set status = 'compatible' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'halal';
update marts.dish_dietary set status = 'omit_on_request' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'pork_free';
