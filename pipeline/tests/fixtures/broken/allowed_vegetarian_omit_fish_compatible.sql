-- AC-11-09: a weaker diet status than its prerequisites is fine (vegetarian `omit_on_request`, fish
-- `compatible`, pork `omit_on_request`), and an equal one too (vegan and halal `omit_on_request`).
-- passes: assert_dietary_no_stronger_than_prerequisites
update marts.dish_dietary set status = 'omit_on_request' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'vegetarian';
update marts.dish_dietary set status = 'compatible' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'fish_free';
update marts.dish_dietary set status = 'omit_on_request' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'pork_free';
update marts.dish_dietary set status = 'omit_on_request' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'vegan';
update marts.dish_dietary set status = 'omit_on_request' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'halal';
