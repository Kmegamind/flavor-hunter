-- Wikidata aliases: one row per alias of an item (qid -> stg_wd__items).
select
    qid,
    source,
    alias,
    alias_norm,
    alias_key
from {{ source('raw', 'wd_aliases') }}
