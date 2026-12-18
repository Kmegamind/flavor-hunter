-- AC-11-09 [safety]: vegetarian `compatible` is stronger than its prerequisite shellfish_free `not_compatible`.
-- fails: assert_dietary_no_stronger_than_prerequisites
update marts.dish_dietary set status = 'compatible' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'vegetarian';
update marts.dish_dietary set status = 'not_compatible' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'shellfish_free';
