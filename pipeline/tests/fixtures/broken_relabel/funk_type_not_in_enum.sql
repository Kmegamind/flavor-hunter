-- AC-11-42: `smoky` is not one of the 6 funk types.
-- fails: assert_relabel_funk_type_in_enum
update raw.relabel_dishes set funk_type = 'smoky' where dish_id = 'T-8/ref';
