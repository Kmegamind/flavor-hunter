import pycountry
import pytest

from flavor_pipeline import countries


@pytest.mark.parametrize(("name", "iso"), [
    ("Japan", "JP"), ("United States", "US"), ("Türkiye", "TR"), ("Turkey", "TR"), ("Korea", "KR"),
    ("South Korea", "KR"), ("North Korea", "KP"), ("Czech Republic", "CZ"), ("Czechia", "CZ"),
    ("Côte d’Ivoire", "CI"), ("Côte d'Ivoire", "CI"), ("Ivory Coast", "CI"), ("Brunei Darussalam", "BN"),
    ("England", "GB"), ("Scotland", "GB"), ("Wales", "GB"), ("Republic of Ireland", "IE"),
    # historic / official / regional Wikidata names -> modern country
    ("People's Republic of China", "CN"), ("Qing dynasty", "CN"), ("Russian Empire", "RU"),
    ("Soviet Union", "RU"), ("Korean Empire", "KR"), ("Joseon", "KR"), ("Empire of Japan", "JP"),
    ("Ottoman Empire", None), ("Hawaii", "US"), ("Bavaria", "DE"), ("Yucatán", "MX"), ("Sicily", "IT"),
    # HK / MO / TW keep their own codes
    ("Hong Kong", "HK"), ("British Hong Kong", "HK"), ("Macau", "MO"), ("Macao", "MO"),
    ("Portuguese Macau", "MO"), ("Taiwan", "TW"), ("Tainan", "TW"),
    # not countries
    ("Levant", None), ("Global", None), ("nan", None), ("", None), (None, None), ("Kosovo", None),
])
def test_to_iso(name, iso):
    assert countries.to_iso(name) == iso


def test_olympic_display_names():
    assert countries.display_name("HK") == "Hong Kong, China"
    assert countries.display_name("MO") == "Macao, China"
    assert countries.display_name("TW") == "Chinese Taipei"
    assert countries.display_name("tw") == "Chinese Taipei"


def test_display_names_are_short_forms():
    # pycountry names like "Korea, Republic of" must never reach users; only the two Olympic names have commas
    for c in pycountry.countries:
        name = countries.display_name(c.alpha_2)
        if c.alpha_2 not in ("HK", "MO"):
            assert ", " not in name, (c.alpha_2, name)
        assert "Province of China" not in name
    assert countries.display_name("KR") == "South Korea"
    assert countries.display_name("RU") == "Russia"


def test_unknown_code_raises():
    with pytest.raises(KeyError):
        countries.display_name("ZZ")


@pytest.mark.parametrize(("name", "kind", "iso", "hints"), [
    ("Italy", "country", "IT", frozenset()),
    ("Levant", "region", None, frozenset({"Western Asia"})),
    ("Middle East", "region", None, frozenset({"Western Asia", "Northern Africa"})),
    ("Global", "global", None, frozenset()),
    ("Atlantis", "unmapped", None, frozenset()),
    ("nan", "empty", None, frozenset()),
])
def test_classify(name, kind, iso, hints):
    assert countries.classify(name) == (kind, iso, hints)


def test_synonyms_point_at_real_codes():
    for name, code in countries.SYNONYMS.items():
        assert pycountry.countries.get(alpha_2=code) is not None, name
        assert name == name.casefold()
