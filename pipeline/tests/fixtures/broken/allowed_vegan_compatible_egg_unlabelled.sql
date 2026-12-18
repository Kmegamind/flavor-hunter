-- AC-11-09: shellfish and egg join the prerequisites only once labelled: vegan `compatible` with egg and
-- shellfish still unlabelled (`unknown`) is allowed (the egg-free filter hides the dish anyway).
-- passes: assert_dietary_no_stronger_than_prerequisites
update marts.dish_dietary set status = 'compatible' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'vegan';
update marts.dish_dietary set status = 'compatible' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'vegetarian';
update marts.dish_dietary set status = 'compatible' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'dairy_free';
update marts.dish_dietary set status = 'compatible' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'fish_free';
update marts.dish_dietary set status = 'compatible' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'pork_free';
update marts.dish_dietary set status = 'unknown' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'egg_free';
update marts.dish_dietary set status = 'unknown' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'shellfish_free';
