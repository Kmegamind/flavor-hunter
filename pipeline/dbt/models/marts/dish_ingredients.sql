-- One row per flavour-grammar ingredient: the table the app loads as `dish_ingredients` (recipes, skip terms,
-- "Skip the {ingredient}." notes). Tiers: base (sauce, broth), body (main components), accent (garnish, finish).
-- Only an explicit `"optional": true` makes an ingredient optional, as in the dietary models (#16): anything else
-- counts as required. tests/marts/assert_dish_ingredients_cover_grammar.sql checks that no item is dropped.
-- (Starts with a CTE: dbt's unit tests inject their fixtures at the first `with`, which must not be the one in
-- `with ordinality`.)
with dishes as (
    select dish_id, flavour_grammar from {{ ref('stg_catalog__dishes') }}
)

select
    d.dish_id,
    t.tier,
    i.position,
    i.item ->> 'ingredient' as ingredient,
    {{ lexicon_norm("i.item ->> 'ingredient'") }} as ingredient_norm,
    case when jsonb_typeof(i.item -> 'prominence') = 'number' then (i.item ->> 'prominence')::float8 end
        as prominence,
    array(
        select v.dim
        from jsonb_array_elements_text(
            case when jsonb_typeof(i.item -> 'drives') = 'array' then i.item -> 'drives' else '[]'::jsonb end)
            with ordinality as v (dim, n)
        order by v.n) as drives,
    coalesce(i.item -> 'optional' = 'true'::jsonb, false) as is_optional
from dishes as d
cross join lateral (values ('base'), ('body'), ('accent')) as t (tier)
cross join lateral jsonb_array_elements(
    case when jsonb_typeof(d.flavour_grammar -> t.tier) = 'array' then d.flavour_grammar -> t.tier
         else '[]'::jsonb end)
    with ordinality as i (item, position)
