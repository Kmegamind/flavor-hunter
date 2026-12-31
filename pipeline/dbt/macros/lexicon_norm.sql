{#- Normalise text the way the ingredient lexicon's `matching` field (rule 1) and flavor_pipeline.normalize.norm do:
    special letters (ß->ss, đ->d, ı->i, ø->o, æ->ae, ł->l, œ->oe, þ->th, curly apostrophes), diacritics removed
    (Latin letters, through a fixed translate table generated from Unicode NFKD), lower-case, '&' -> ' and ',
    apostrophes dropped, every run of other non-alphanumeric characters -> one space, trimmed.
    pipeline/tests/test_dietary_derived.py checks the SQL result against the Python matcher on the whole catalog. -#}

{#- The character steps of lexicon_norm (special letters, diacritics, lower-case, '&' -> ' and ', apostrophes
    dropped), before the non-alphanumeric runs become spaces: flavor_pipeline.normalize.fold. lexicon_norm(x) is
    lexicon_words(lexicon_fold(x)). The list items of AC-11-103 (#418) are split on the original text, not on this
    folded one (macro list_item_ids).
    AC-11-113 (#424) [safety]: the input is taken to its NFC form first, so canonically equivalent spellings (NFC
    and NFD) give the same words. NFC stays a keyword, not a string literal: flavor_pipeline.unicode_classes reads
    this macro's string literals to find the translate table. -#}
{% macro lexicon_fold(expr) -%}
replace(replace(
    lower(translate(
        replace(replace(replace(replace(replace(normalize({{ expr }}, NFC), 'ß', 'ss'), 'æ', 'ae'), 'Æ', 'ae'), 'œ', 'oe'), 'þ', 'th'),
        'đĐıøØłŁ’‘ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝàáâãäåçèéêëìíîïñòóôõöùúûüýÿĀāĂăĄąĆćĈĉĊċČčĎďĒēĔĕĖėĘęĚěĜĝĞğĠġĢģĤĥĨĩĪīĬĭĮįİĴĵĶķĹĺĻļĽľŃńŅņŇňŌōŎŏŐőŔŕŖŗŘřŚśŜŝŞşŠšŢţŤťŨũŪūŬŭŮůŰűŲųŴŵŶŷŸŹźŻżŽžſƠơƯưǍǎǏǐǑǒǓǔǕǖǗǘǙǚǛǜǞǟǠǡǦǧǨǩǪǫǬǭǰǴǵǸǹǺǻȀȁȂȃȄȅȆȇȈȉȊȋȌȍȎȏȐȑȒȓȔȕȖȗȘșȚțȞȟȦȧȨȩȪȫȬȭȮȯȰȱȲȳḀḁḂḃḄḅḆḇḈḉḊḋḌḍḎḏḐḑḒḓḔḕḖḗḘḙḚḛḜḝḞḟḠḡḢḣḤḥḦḧḨḩḪḫḬḭḮḯḰḱḲḳḴḵḶḷḸḹḺḻḼḽḾḿṀṁṂṃṄṅṆṇṈṉṊṋṌṍṎṏṐṑṒṓṔṕṖṗṘṙṚṛṜṝṞṟṠṡṢṣṤṥṦṧṨṩṪṫṬṭṮṯṰṱṲṳṴṵṶṷṸṹṺṻṼṽṾṿẀẁẂẃẄẅẆẇẈẉẊẋẌẍẎẏẐẑẒẓẔẕẖẗẘẙẛẠạẢảẤấẦầẨẩẪẫẬậẮắẰằẲẳẴẵẶặẸẹẺẻẼẽẾếỀềỂểỄễỆệỈỉỊịỌọỎỏỐốỒồỔổỖỗỘộỚớỜờỞởỠỡỢợỤụỦủỨứỪừỬửỮữỰựỲỳỴỵỶỷỸỹ',
        'ddiooll''''AAAAAACEEEEIIIINOOOOOUUUUYaaaaaaceeeeiiiinooooouuuuyyAaAaAaCcCcCcCcDdEeEeEeEeEeGgGgGgGgHhIiIiIiIiIJjKkLlLlLlNnNnNnOoOoOoRrRrRrSsSsSsSsTtTtUuUuUuUuUuUuWwYyYZzZzZzsOoUuAaIiOoUuUuUuUuUuAaAaGgKkOoOojGgNnAaAaAaEeEeIiIiOoOoRrRrUuUuSsTtHhAaEeOoOoOoOoYyAaBbBbBbCcDdDdDdDdDdEeEeEeEeEeFfGgHhHhHhHhHhIiIiKkKkKkLlLlLlLlMmMmMmNnNnNnNnOoOoOoOoPpPpRrRrRrRrSsSsSsSsSsTtTtTtTtUuUuUuUuUuVvVvWwWwWwWwWwXxXxYyZzZzZzhtwysAaAaAaAaAaAaAaAaAaAaAaAaEeEeEeEeEeEeEeEeIiIiOoOoOoOoOoOoOoOoOoOoOoOoUuUuUuUuUuUuUuYyYyYyYy'
    )),
    '&', ' and '),
    '''', '')
{%- endmacro %}

{#- The last step of lexicon_norm on folded text: every run of non-alphanumeric characters -> one space, trimmed. -#}
{% macro lexicon_words(folded) -%}
trim(regexp_replace({{ folded }}, '[^[:alnum:]]+', ' ', 'g'))
{%- endmacro %}

{% macro lexicon_norm(expr) -%}
{{ lexicon_words(lexicon_fold(expr)) }}
{%- endmacro %}

{#- Regex for one normalised lexicon term (matching rule 2): the term as whole words, optionally followed by 's'
    or 'es'; a term ending in consonant + 'y' matches 'y' or 'ies'. Terms are [a-z0-9 ] only (table check), so they
    need no escaping. Use it between spaces on text padded with one space at each end. -#}
{% macro lexicon_term_regex(term) -%}
case when {{ term }} ~ '[^aeiou]y$' then left({{ term }}, -1) || '(?:y|ies)' else {{ term }} || '(?:s|es)?' end
{%- endmacro %}
