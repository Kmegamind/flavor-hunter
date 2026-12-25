-- AC-11-42: pop_home_CN is in [0, 1].
-- fails: assert_popularity_scores_in_range
update raw.dish_popularity set pop_home_cn = -0.01 where dish_id = 'T-N2/ref';
