-- AC-11-42 (numbing vs source, C6): a numbing source of 0.3 with numbing 0.
-- fails: assert_relabel_numbing_matches_source
update raw.relabel_flavour_sources set numbing = 0.3 where dish_id = 'T-2/ref';
