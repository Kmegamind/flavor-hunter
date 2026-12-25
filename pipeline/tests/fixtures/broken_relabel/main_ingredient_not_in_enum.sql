-- AC-11-42: `venison` is not one of the 17 main ingredients (v2.4 files it under `game`).
-- fails: assert_relabel_main_ingredient_in_enum
update raw.relabel_dishes set main_ingredient = 'venison' where dish_id = 'T-11/ref';
