-- AC-11-42: taste dims are in [0, 1]; -0.05 and 1.05 are on the grid but out of range.
-- fails: assert_relabel_dims_in_range_and_on_grid
update raw.relabel_dishes set bitter = -0.05 where dish_id = 'T-10/ref';
update raw.relabel_dishes set richness = 1.05 where dish_id = 'T-6/ref';
