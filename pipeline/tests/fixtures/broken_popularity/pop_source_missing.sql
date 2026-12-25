-- AC-11-42: every loaded row has a pop_source.
-- fails: assert_popularity_pop_source_in_enum
update raw.dish_popularity set pop_source = null where dish_id = 'T-6/ref';
