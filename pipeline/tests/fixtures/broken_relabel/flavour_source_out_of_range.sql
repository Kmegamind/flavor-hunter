-- AC-11-42: every flavour-source family is in [0, 1].
-- fails: assert_relabel_scales_in_range
update raw.relabel_flavour_sources set caramel = 1.5 where dish_id = 'T-10/ref';
