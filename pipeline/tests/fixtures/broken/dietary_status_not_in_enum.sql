-- AC-11-08, AC-07-01: each dietary status in the 5-value enum. The column turned into text with a 6th value.
-- fails: accepted_values_dish_dietary_status__not_compatible__variant_only__unknown__omit_on_request__compatible
alter table marts.dish_dietary alter column status type text using status::text;
update marts.dish_dietary set status = 'probably_fine' where dish_id = (select min(dish_id) from marts.dim_dish) and rule = 'sesame_free';
