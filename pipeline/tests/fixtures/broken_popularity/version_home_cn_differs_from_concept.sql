-- AC-11-42 (owner rule): a version of China inherits its concept's pop_home_CN too.
-- fails: assert_popularity_versions_share_concept
update marts.dim_dish set pop_home_cn = 0.9 where dish_id = 'T-7/egg';
