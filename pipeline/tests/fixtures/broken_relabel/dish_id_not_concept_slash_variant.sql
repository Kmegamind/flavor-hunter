-- AC-11-44: a dish id whose prefix is not its concept id.
-- fails: assert_relabel_dish_id_is_concept_slash_variant
update raw.relabel_dishes set concept_id = 'T-99' where dish_id = 'T-3/ref';
