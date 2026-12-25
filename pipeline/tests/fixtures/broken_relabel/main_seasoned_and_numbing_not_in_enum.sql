-- AC-11-42: main_seasoned is `carried` or `plain`; numbing is 0, 1 or 2.
-- fails: assert_relabel_main_seasoned_and_numbing_in_enum
update raw.relabel_dishes set main_seasoned = 'marinated' where dish_id = 'T-3/ref';
update raw.relabel_dishes set numbing = 3 where dish_id = 'T-9/ref';
