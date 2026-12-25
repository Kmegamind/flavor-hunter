-- AC-11-42: china_tier is null outside China (a valid tier value on a dish of Turkey is still refused).
-- fails: assert_popularity_home_cn_only_for_china
-- passes: assert_popularity_china_tier_in_enum
update marts.dim_dish set china_tier = 'everyday' where dish_id = 'T-3/ref';
