-- AC-11-42 (crisp_strength vs element, C4): a crisp element with crisp_strength 0.
-- fails: assert_relabel_crisp_strength_matches_element
update raw.relabel_dishes set crisp_strength = 0 where dish_id = 'T-11/ref';
