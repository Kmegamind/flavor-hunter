-- AC-11-42, AC-11-47: salty confidence is fixed at `l`; `m` (a valid value elsewhere) is refused for salty.
-- fails: assert_relabel_salty_conf_is_l
-- passes: assert_relabel_conf_values
update raw.relabel_dishes set conf = jsonb_set(conf::jsonb, '{salty}', '"m"') where dish_id = 'T-12/ref';
