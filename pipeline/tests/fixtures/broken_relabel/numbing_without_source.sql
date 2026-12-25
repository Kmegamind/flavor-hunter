-- AC-11-42 (numbing vs source, C6): numbing 1 with no numbing flavour source.
-- fails: assert_relabel_numbing_matches_source
update raw.relabel_flavour_sources set numbing = 0 where dish_id = 'T-9/ref';
