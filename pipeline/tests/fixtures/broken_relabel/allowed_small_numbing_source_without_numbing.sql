-- AC-11-42 (numbing vs source, C6): a numbing source below 0.3 with numbing 0 is allowed (the check is not
-- stricter than the rule).
-- passes: assert_relabel_numbing_matches_source
update raw.relabel_flavour_sources set numbing = 0.25 where dish_id = 'T-1/ref';
