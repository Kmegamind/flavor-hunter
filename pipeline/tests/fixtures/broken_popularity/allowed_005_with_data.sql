-- AC-11-42: a dish with data may score 0.05 (only none forces 0.05, not the other way round).
-- passes: assert_popularity_no_data_is_005
update raw.dish_popularity set pop_global = 0.05 where dish_id = 'T-12/ref';
