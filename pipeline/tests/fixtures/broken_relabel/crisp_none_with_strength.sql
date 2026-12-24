-- AC-11-42 (crisp_strength vs element, C4): crisp_element none with a crisp_strength above 0.
-- fails: assert_relabel_crisp_strength_matches_element
update raw.relabel_dishes set crisp_strength = 0.2 where dish_id = 'T-1/ref';
