-- #259: every popularity row joins a catalog dish.
-- fails: assert_popularity_one_row_per_known_dish
insert into raw.dish_popularity (dish_id, pop_global, pop_source, pop_home_cn, pop_home_cn_source, china_tier, version, computed_at) select 'T-99/ref', pop_global, pop_source, pop_home_cn, pop_home_cn_source, china_tier, version, computed_at from raw.dish_popularity where dish_id = 'T-1/ref';
