-- AC-11-42: no data (pop_source none) means pop_global = 0.05.
-- fails: assert_popularity_no_data_is_005
update raw.dish_popularity set pop_global = 0.2 where dish_id = 'T-3/ref';
