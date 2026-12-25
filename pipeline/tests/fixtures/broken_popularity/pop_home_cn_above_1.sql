-- AC-11-42: pop_home_CN is in [0, 1].
-- fails: assert_popularity_scores_in_range
update raw.dish_popularity set pop_home_cn = 1.0004 where dish_id = 'T-9/ref';
