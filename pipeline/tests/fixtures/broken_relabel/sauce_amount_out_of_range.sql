-- AC-11-42: sauce_amount is in [0, 1].
-- fails: assert_relabel_scales_in_range
update raw.relabel_dishes set sauce_amount = 1.2 where dish_id = 'T-N1/ref';
