-- AC-11-44: concept T-7 with no common version.
-- fails: assert_relabel_one_common_version_per_concept
update raw.relabel_dishes set is_common_version = false where dish_id = 'T-7/ref';
