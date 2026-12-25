-- AC-11-42 (funky_savoury vs funky_ferment): funky_savoury needs funky_ferment >= 0.5.
-- fails: assert_relabel_funky_savoury_needs_funky_ferment
update raw.relabel_dishes set funky_ferment = 0.45 where dish_id = 'T-8/ref';
