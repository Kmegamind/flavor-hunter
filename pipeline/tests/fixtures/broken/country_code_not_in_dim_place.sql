-- AC-11-08: country_code either null or present in dim_place.
-- fails: relationships_dim_dish_country_code__iso2__ref_dim_place_
update marts.dim_dish set country_code = 'ZZ' where dish_id = (select min(dish_id) from marts.dim_dish);
