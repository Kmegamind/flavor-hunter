-- AC-11-09 [safety]: halal `omit_on_request` while pork is `unknown`.
-- fails: assert_dietary_no_stronger_than_prerequisites
update marts.dish_dietary set status = 'omit_on_request' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'halal';
update marts.dish_dietary set status = 'unknown' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'pork_free';
