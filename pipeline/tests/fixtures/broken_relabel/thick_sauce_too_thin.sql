-- AC-11-42 (carrier vs sauce scales, C2): thick_sauce needs sauce_thickness >= 0.5.
-- fails: assert_relabel_carrier_matches_sauce_scales
update raw.relabel_dishes set sauce_thickness = 0.45 where dish_id = 'T-2/ref';
