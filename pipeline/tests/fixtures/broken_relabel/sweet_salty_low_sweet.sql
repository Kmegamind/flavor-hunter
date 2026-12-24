-- AC-11-42 (rubric v2.4): sweet_salty needs sweet >= 0.25; 0.2 is below.
-- fails: assert_relabel_sweet_salty_needs_sweet
update raw.relabel_dishes set sweet = 0.2 where dish_id = 'T-7/egg';
