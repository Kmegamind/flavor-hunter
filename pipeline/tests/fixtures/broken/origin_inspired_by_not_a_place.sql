-- AC-11-35: every inspired-by code is a row of the places table.
-- fails: array_values_in_dim_dish_inspired_by__iso2__ref_dim_place_
update marts.dim_dish set inspired_by = '{ZZ}' where dish_id = (select min(dish_id) from marts.dim_dish where origin_kind = 'fusion');
