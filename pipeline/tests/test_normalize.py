import pytest

from flavor_pipeline.normalize import key, norm, strip_parens, variants_of


@pytest.mark.parametrize(("raw", "expected"), [
    ("Hachée", "hachee"),
    ("Phở bò", "pho bo"),
    ("Mac & Cheese", "mac and cheese"),
    ("Kokoreç", "kokorec"),
    ("Smørrebrød", "smorrebrod"),
    ("Käsespätzle", "kasespatzle"),
    ("Straße", "strasse"),
    ("Bún chả", "bun cha"),
    ("Kilawing tokwa’t baboy", "kilawing tokwat baboy"),
    ("  Pad   thai!! ", "pad thai"),
    ("chili_crab", "chili crab"),
    ("œufs en meurette", "oeufs en meurette"),
    ("Łazanki", "lazanki"),
    ("", ""),
    (None, ""),
])
def test_norm(raw, expected):
    assert norm(raw) == expected


def test_key_ignores_spacing():
    assert key("Hot pot") == key("Hotpot") == "hotpot"
    assert key("Siu-mai") == key("Siu mai")


def test_strip_parens_and_variants():
    assert strip_parens("Manti (Central Asian)") == "Manti"
    assert variants_of("Manti (Central Asian)") == {"Manti (Central Asian)", "Manti"}
    assert variants_of("Pão de queijo / Chipa") == {"Pão de queijo / Chipa", "Pão de queijo", "Chipa"}
    # variants with a key shorter than 3 characters are too ambiguous and dropped
    assert variants_of("Bo / Ga") == {"Bo / Ga"}
