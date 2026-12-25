-- AC-11-42: pop_global is in [0, 1].
-- fails: assert_popularity_scores_in_range
update raw.dish_popularity set pop_global = -0.01 where dish_id = 'T-12/ref';
