-- AC-11-42: china_tier is everyday / well_known / regional / rare.
-- fails: assert_popularity_china_tier_in_enum
update raw.dish_popularity set china_tier = 'common' where dish_id = 'T-2/ref';
