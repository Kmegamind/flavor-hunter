-- AC-06-12: the overrides file is applied exactly, whatever it holds. Three checks:
-- 1. the flag column holds only '' (flag for the code) or 'none' (no flag);
-- 2. every place with a display-name override shows exactly that name in dim_place (catches the Python pipeline
--    and the seed drifting apart, since dim_place takes the name the pipeline staged);
-- 3. every place shows a flag unless the file says none, and none means no flag.
select 'flag value' as problem, s.iso2, coalesce(s.flag, '') as expected, null as actual
from {{ ref('place_overrides') }} s
where coalesce(s.flag, '') not in ('', 'none')
union all
select 'display_name', s.iso2, s.display_name, p.display_name
from {{ ref('place_overrides') }} s
join {{ ref('dim_place') }} p on p.iso2 = s.iso2
where s.display_name is not null
  and (p.display_name <> s.display_name or p.display_name_source <> 'place_overrides')
union all
select 'flag', p.iso2, coalesce(s.flag, ''), coalesce(p.flag_emoji, '(none)')
from {{ ref('dim_place') }} p
left join {{ ref('place_overrides') }} s on s.iso2 = p.iso2
where (s.flag = 'none') <> (p.flag_emoji is null)
   or (coalesce(s.flag, '') <> 'none' and p.flag_emoji is null)
