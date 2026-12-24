-- AC-11-42: `soup` is not one of the 10 carriers (a soup is `broth`).
-- fails: assert_relabel_carrier_in_enum
update raw.relabel_dishes set carrier = 'soup' where dish_id = 'T-8/ref';
