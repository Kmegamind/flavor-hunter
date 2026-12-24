-- AC-11-42: bitter-led dishes have no pattern of their own, so `bitter_led` is not one of the 14 values.
-- fails: assert_relabel_pattern_in_enum
update raw.relabel_dishes set pattern = 'bitter_led' where dish_id = 'T-1/ref';
