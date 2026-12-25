-- AC-11-42: 0 and 1 are inside the range (the check is not stricter than the rule).
-- passes: assert_popularity_scores_in_range
update raw.dish_popularity set pop_global = 0 where dish_id = 'T-1/ref';
update raw.dish_popularity set pop_home_cn = 1 where dish_id = 'T-2/ref';
