-- AC-11-08: meal_role in the 6 accepted values.
-- fails: accepted_values_dim_dish_meal_role__main__snack__dessert__side__small_plate__seasonal
update marts.dim_dish set meal_role = 'brunch' where dish_id = (select min(dish_id) from marts.dim_dish);
