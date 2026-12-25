-- AC-11-42: every catalog dish has pop_global (no data -> 0.05). Breaks the mart directly: the model fills it.
-- fails: assert_popularity_every_dish_has_pop_global
update marts.dim_dish set pop_global = null where dish_id = 'T-10/ref';
