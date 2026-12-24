-- AC-11-42: every dish has its flavour-source row.
-- fails: assert_relabel_rows_fully_labelled
-- fails: assert_relabel_numbing_matches_source
delete from raw.relabel_flavour_sources where dish_id = 'T-3/ref';
