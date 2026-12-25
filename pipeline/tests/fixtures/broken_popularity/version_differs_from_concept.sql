-- AC-11-42 (owner rule): a version row inherits its concept's popularity; T-7/egg delivered with its own score.
-- rebuild: dim_dish
-- fails: assert_popularity_versions_share_concept
insert into raw.dish_popularity (dish_id, pop_global, pop_source, pop_home_cn, pop_home_cn_source, china_tier, version, computed_at) select 'T-7/egg', 0.9, pop_source, pop_home_cn, pop_home_cn_source, china_tier, version, computed_at from raw.dish_popularity where dish_id = 'T-7/ref';
