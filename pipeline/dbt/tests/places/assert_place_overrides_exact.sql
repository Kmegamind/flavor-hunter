-- AC-06-12: overrides are applied exactly. Two checks:
-- 1. the overrides seed holds the names the Passport PRD fixed, letter for letter;
-- 2. every place with an override shows exactly that name in dim_place (catches the Python pipeline and the
--    seed drifting apart, since dim_place takes the name the pipeline staged).
with required(iso2, display_name) as (
    values ('HK', 'Hong Kong, China'), ('MO', 'Macao, China'), ('TW', 'Chinese Taipei'),
           ('IR', 'Iran'), ('RU', 'Russia'), ('PS', 'Palestine'), ('CD', 'DR Congo')
)
select 'seed' as problem, r.iso2, r.display_name as expected, s.display_name as actual
from required r
left join {{ ref('place_overrides') }} s on s.iso2 = r.iso2
where s.display_name is distinct from r.display_name
union all
select 'dim_place', s.iso2, s.display_name, p.display_name
from {{ ref('place_overrides') }} s
join {{ ref('dim_place') }} p on p.iso2 = s.iso2
where s.display_name is not null
  and (p.display_name <> s.display_name or p.display_name_source <> 'place_overrides')
