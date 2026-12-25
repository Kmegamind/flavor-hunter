-- AC-11-42: pop_home_CN is null for dishes outside China, never filled.
-- fails: assert_popularity_home_cn_only_for_china
update marts.dim_dish set pop_home_cn = 0.5, pop_home_cn_source = 'fixture_tier_rank' where dish_id = 'T-1/ref';
