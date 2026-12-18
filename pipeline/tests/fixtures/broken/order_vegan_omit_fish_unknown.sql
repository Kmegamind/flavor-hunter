-- AC-11-09 [safety]: vegan `omit_on_request` is stronger than its prerequisite fish_free `unknown`.
-- fails: assert_dietary_no_stronger_than_prerequisites
update marts.dish_dietary set status = 'omit_on_request' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'vegan';
update marts.dish_dietary set status = 'unknown' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'fish_free';
