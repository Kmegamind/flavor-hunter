-- AC-11-35: origin_kind is null (not yet labelled) or one of the five kinds.
-- fails: accepted_values_dim_dish_origin_kind__traditional__fusion__diaspora__modern__shared
update marts.dim_dish set origin_kind = 'invented' where dish_id = (select min(dish_id) from marts.dim_dish where origin_kind is not null);
