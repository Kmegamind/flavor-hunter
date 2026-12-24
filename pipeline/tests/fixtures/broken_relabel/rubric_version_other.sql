-- AC-11-42, AC-11-46: only rubric v2.3 and v2.4 rows are accepted.
-- fails: assert_relabel_rubric_version_accepted
update raw.relabel_dishes set rubric_version = 'v2.2' where dish_id = 'T-1/ref';
