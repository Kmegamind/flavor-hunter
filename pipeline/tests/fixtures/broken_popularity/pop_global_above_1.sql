-- AC-11-42: pop_global is in [0, 1]; 1.0004 (the pre-fix rounding error) is refused, never truncated.
-- fails: assert_popularity_scores_in_range
update raw.dish_popularity set pop_global = 1.0004 where dish_id = 'T-1/ref';
