-- AC-11-42, AC-11-44: every row is fully labelled; a row without a pattern or provenance is not.
-- fails: assert_relabel_rows_fully_labelled
update raw.relabel_dishes set pattern = null where dish_id = 'T-3/ref';
update raw.relabel_dishes set instruction_sha256 = null where dish_id = 'T-6/ref';
