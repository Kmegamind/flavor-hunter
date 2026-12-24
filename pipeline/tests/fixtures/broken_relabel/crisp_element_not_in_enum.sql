-- AC-11-42: `crackling` is not one of the 7 crisp elements (it is `crisp_skin`).
-- fails: assert_relabel_crisp_element_in_enum
update raw.relabel_dishes set crisp_element = 'crackling' where dish_id = 'T-11/ref';
