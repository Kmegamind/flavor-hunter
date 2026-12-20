-- AC-11-35: a diaspora dish may name no single homeland place (the rules are not stricter than the spec).
-- passes: assert_dim_dish_origin_rules
update marts.dim_dish set origin_kind = 'diaspora', inspired_by = '{}' where dish_id = (select min(dish_id) from marts.dim_dish where origin_kind = 'fusion');
