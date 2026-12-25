-- AC-11-42: per-field confidence values are h, m or l.
-- fails: assert_relabel_conf_values
update raw.relabel_dishes set conf = jsonb_set(conf::jsonb, '{umami}', '"high"') where dish_id = 'T-2/ref';
