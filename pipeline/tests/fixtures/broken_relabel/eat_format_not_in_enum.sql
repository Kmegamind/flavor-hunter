-- AC-11-42: `bento` is not one of the 14 eat formats.
-- fails: assert_relabel_eat_format_in_enum
update raw.relabel_dishes set eat_format = 'bento' where dish_id = 'T-N2/ref';
