-- AC-11-50: a dish whose dish row and flavour-source row are both v2.3 is allowed.
-- passes: assert_relabel_dish_and_sources_same_rubric_version
update raw.relabel_dishes set rubric_version = 'v2.3'
where dish_id = (select min(dish_id) from raw.relabel_dishes where rubric_version = 'v2.4');
update raw.relabel_flavour_sources set rubric_version = 'v2.3'
where dish_id = (select min(dish_id) from raw.relabel_flavour_sources where rubric_version = 'v2.4');
