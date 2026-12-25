-- AC-11-42: pop_home_CN_source is null exactly when pop_home_CN is null.
-- fails: assert_popularity_home_cn_source_paired
update raw.dish_popularity set pop_home_cn_source = null where dish_id = 'T-2/ref';
