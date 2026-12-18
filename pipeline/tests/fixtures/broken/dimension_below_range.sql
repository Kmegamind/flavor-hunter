-- AC-11-08: every flavour dimension in [0, 1], below the range too.
-- fails: in_range_dim_dish_chili_heat__1__0
update marts.dim_dish set chili_heat = -0.1 where dish_id = (select min(dish_id) from marts.dim_dish);
