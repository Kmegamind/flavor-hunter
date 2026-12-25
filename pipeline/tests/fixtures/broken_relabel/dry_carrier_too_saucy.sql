-- AC-11-42 (carrier vs sauce scales, C3): a dry carrier allows sauce_amount <= 0.35 only.
-- fails: assert_relabel_carrier_matches_sauce_scales
update raw.relabel_dishes set sauce_amount = 0.4 where dish_id = 'T-6/ref';
