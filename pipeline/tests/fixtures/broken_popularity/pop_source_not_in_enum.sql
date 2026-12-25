-- AC-11-42: pop_source is wikimedia / wikimedia_parent_x0.8 / none.
-- fails: assert_popularity_pop_source_in_enum
update raw.dish_popularity set pop_source = 'wikipedia' where dish_id = 'T-1/ref';
