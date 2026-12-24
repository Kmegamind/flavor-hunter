-- AC-11-42: make_time_min is a multiple of 5, home_make_difficulty 0-3, eat_out_us 1-5.
-- fails: assert_relabel_practicality_in_range
update raw.relabel_dishes set make_time_min = 17 where dish_id = 'T-3/ref';
update raw.relabel_dishes set home_make_difficulty = 4 where dish_id = 'T-6/ref';
update raw.relabel_dishes set eat_out_us = 0 where dish_id = 'T-9/ref';
