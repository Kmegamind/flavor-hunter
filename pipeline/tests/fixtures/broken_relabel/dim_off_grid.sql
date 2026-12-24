-- AC-11-42: taste dims sit on the 0.05 grid; 0.33 does not.
-- fails: assert_relabel_dims_in_range_and_on_grid
update raw.relabel_dishes set sweet = 0.33 where dish_id = 'T-1/ref';
