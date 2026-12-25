-- AC-11-42: carrier porridge needs sauce_thickness >= 0.5.
-- fails: assert_relabel_porridge_needs_thick_sauce
update raw.relabel_dishes set sauce_thickness = 0.45 where dish_id = 'T-N1/ref';
