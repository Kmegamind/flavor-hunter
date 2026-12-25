-- AC-11-42 (carrier vs sauce scales, C1): a broth needs sauce_amount >= 0.85.
-- fails: assert_relabel_carrier_matches_sauce_scales
update raw.relabel_dishes set sauce_amount = 0.8 where dish_id = 'T-12/ref';
