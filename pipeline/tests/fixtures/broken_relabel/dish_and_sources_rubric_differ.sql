-- AC-11-50: the dish row the catalog uses is v2.4, but the only flavour-source row of that dish is v2.3.
-- fails: assert_relabel_dish_and_sources_same_rubric_version
update raw.relabel_flavour_sources set rubric_version = 'v2.3'
where dish_id = (select min(dish_id) from raw.relabel_dishes where rubric_version = 'v2.4');
