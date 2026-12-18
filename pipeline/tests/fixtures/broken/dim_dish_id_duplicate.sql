-- AC-11-08: dish_id unique. The same dish twice.
-- fails: unique_dim_dish_dish_id
insert into marts.dim_dish select * from marts.dim_dish where dish_id = (select min(dish_id) from marts.dim_dish);
