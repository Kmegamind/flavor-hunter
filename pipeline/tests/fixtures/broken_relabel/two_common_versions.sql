-- AC-11-44: concept T-7 with both versions marked common.
-- fails: assert_relabel_one_common_version_per_concept
update raw.relabel_dishes set is_common_version = true where dish_id = 'T-7/egg';
