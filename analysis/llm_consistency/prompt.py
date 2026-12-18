"""Labelling prompts for the LLM self-consistency study (issue #21).

The prompt that produced the catalog's v2 labels was not kept (`label_pipeline.py` is listed as
missing in the backup's MISSING_FILES.md). These prompts are therefore written from the schema v2
dimension registry (`vector_dimension.definition`), the Phase 3 annotation rubric (scale rules,
anchors, boundary rules) and the 0.05 grid the catalog uses. The study tests THIS prompt.

Two variants carry the same content:
- "production": the prompt a labelling pipeline would use;
- "paraphrase": the same definitions, rules and anchors reworded and reordered (prompt sensitivity, H1).

`prompt_hash(variant)` is the sha256 of the variant's system prompt plus the user template; it is stored
with every model output.
"""

from __future__ import annotations

import hashlib
import json
import math

DIMS = [
    "sweet", "salty", "sour_citrus", "sour_ferment", "umami", "richness", "chili_heat",
    "warm_earthy_spice", "herbaceous_green", "allium_pungent", "hardness", "elasticity",
    "fracturability", "adhesiveness_viscosity", "serving_temp", "funky_ferment", "bitter",
]

# Schema v2 definitions (vector_dimension.definition), anchors from the Phase 3 rubric.
DEFINITIONS = {
    "sweet": "Sugar sweetness as eaten.",
    "salty": "Salt intensity as eaten.",
    "sour_citrus": "Fresh fruit acidity: lime, lemon, calamansi, tamarind, tomato, sumac, unripe mango, dried lime.",
    "sour_ferment": "Acidity from vinegar or lactic fermentation: vinegar, kimchi, sauerkraut, yogurt, sour cream, "
    "verjuice.",
    "umami": "Savoury glutamate/nucleotide depth: broth, aged cheese, soy, fish sauce, tomato paste, mushroom.",
    "richness": "Fat-driven mouth-coating and satiety (not viscosity).",
    "chili_heat": "Capsaicin-type burn (chili, black pepper, mustard/wasabi burn). Sichuan numbing is NOT scored here.",
    "warm_earthy_spice": "Dried warm spices: cumin, coriander seed, cinnamon, clove, cardamom, allspice, star anise, "
    "nutmeg, turmeric, paprika, berbere, baharat, garam masala. Anchors: 0.2 apple pie; 0.9 strong masala chai.",
    "herbaceous_green": "Leafy herb and green-plant aroma: basil, cilantro, mint, parsley, dill, Thai basil, curry "
    "leaf, fenugreek leaf, shiso, celery leaf. Anchors: 0.2 Margherita pizza; 0.9 basil pesto.",
    "allium_pungent": "Sulfurous pungency of garlic, onion, shallot, leek, chive, scallion. Raw > cooked; "
    "caramelised onion counts as sweetness, not pungency. Anchors: 0.2 chicken noodle soup; 0.9 garlic aioli/toum.",
    "hardness": "Force to bite through on the first molar compression (Szczesniak standard hardness scale). "
    "Anchors: 0.2 boiled frankfurter; 0.9 whole roasted almond.",
    "elasticity": "Degree and speed of recovery after partial compression is released (springiness). Stretch "
    "without bounce-back is NOT elasticity. Anchors: 0.2 cube of cheddar; 0.9 gummy bear.",
    "fracturability": "Tendency to snap or shatter abruptly at low deformation instead of bending or mashing "
    "(brittleness). Anchors: 0.2 soft-baked chewy cookie; 0.9 potato chip.",
    "adhesiveness_viscosity": "Work to remove from palate and teeth (solids) or resistance to flow and clinging "
    "(liquids, sauces). Anchors: 0.2 steamed basmati rice; 0.9 peanut butter.",
    "serving_temp": "Temperature as served: 0.00 frozen (about -5 C), 0.25 fridge (about 4 C), 0.50 room (about "
    "20 C), 0.75 warm (about 50 C), 1.00 steaming (75 C or more); interpolate linearly.",
    "funky_ferment": "Pungent fermented / aged / ammoniacal aroma: fish sauce, natto, stinky tofu, blue cheese, "
    "shrimp paste, doubanjiang, offal.",
    "bitter": "Bitterness: bitter melon, bitter greens, coffee, dark chocolate, charring, hops.",
}

# Same content, reworded (paraphrase variant).
DEFINITIONS_PARA = {
    "sweet": "How sugary the dish tastes when eaten.",
    "salty": "How salty the dish tastes when eaten.",
    "sour_citrus": "Sourness that comes from fruit acids, e.g. lemon, lime, calamansi, tamarind, tomato, sumac, "
    "green mango, dried lime.",
    "sour_ferment": "Sourness that comes from vinegar or lactic fermentation, e.g. vinegar, kimchi, sauerkraut, "
    "yogurt, sour cream, verjuice.",
    "umami": "Savoury depth from glutamates and nucleotides, e.g. stock, aged cheese, soy sauce, fish sauce, "
    "tomato paste, mushrooms.",
    "richness": "How much fat coats the mouth and fills you up (this is not thickness).",
    "chili_heat": "Burning heat of the capsaicin kind (chili, black pepper, the burn of mustard or wasabi). The "
    "numbing of Sichuan pepper does NOT count.",
    "warm_earthy_spice": "Aroma of dried warm spices such as cumin, coriander seed, cinnamon, clove, cardamom, "
    "allspice, star anise, nutmeg, turmeric, paprika, berbere, baharat, garam masala. Reference points: apple pie "
    "is 0.2, strong masala chai is 0.9.",
    "herbaceous_green": "Aroma of leafy herbs and green plants such as basil, cilantro, mint, parsley, dill, Thai "
    "basil, curry leaf, fenugreek leaf, shiso, celery leaf. Reference points: Margherita pizza is 0.2, basil pesto "
    "is 0.9.",
    "allium_pungent": "Sharp sulfurous bite of garlic, onion, shallot, leek, chive or scallion; raw is stronger "
    "than cooked, and caramelised onion belongs to sweetness instead. Reference points: chicken noodle soup is 0.2, "
    "garlic aioli or toum is 0.9.",
    "hardness": "How much force the first bite with the molars needs (Szczesniak hardness scale). Reference "
    "points: a boiled frankfurter is 0.2, a whole roasted almond is 0.9.",
    "elasticity": "Springiness: how fully and how fast it bounces back after being pressed half-way. Stretching "
    "that does not bounce back is NOT springiness. Reference points: a cheddar cube is 0.2, a gummy bear is 0.9.",
    "fracturability": "Brittleness: whether it snaps or shatters suddenly rather than bending or mashing. "
    "Reference points: a soft-baked chewy cookie is 0.2, a potato chip is 0.9.",
    "adhesiveness_viscosity": "For solids, how much effort it takes to clear from the palate and teeth; for "
    "liquids and sauces, how thick and clinging they are. Reference points: steamed basmati rice is 0.2, peanut "
    "butter is 0.9.",
    "serving_temp": "Serving temperature on a linear scale: frozen (about -5 C) = 0.00, fridge (about 4 C) = 0.25, "
    "room (about 20 C) = 0.50, warm (about 50 C) = 0.75, steaming (75 C or hotter) = 1.00.",
    "funky_ferment": "Strong fermented, aged or ammonia-like aroma, e.g. fish sauce, natto, stinky tofu, blue "
    "cheese, shrimp paste, doubanjiang, offal.",
    "bitter": "Bitterness, e.g. bitter melon, bitter greens, coffee, dark chocolate, char, hops.",
}

_FORMAT = "{" + ", ".join(f'"{d}": <number 0.00-1.00 in 0.05 steps, or null>' for d in DIMS) + "}"

SYSTEM_PRODUCTION = (
    "You are a food scientist labelling dishes for a taste-profile database. For the dish given, rate each of "
    "the 17 flavour and texture dimensions below.\n\n"
    "Scale rules:\n"
    "1. 0.0 means absent and 1.0 means the most extreme a dish could plausibly be, on one global scale across all "
    "cuisines. Never rescale within a cuisine.\n"
    "2. Score the reference version of the dish as typically served, including its sauce, broth and standard "
    "garnish.\n"
    "3. Composite textures: score the most salient expression a diner meets in a typical bite.\n"
    "4. Use 0.05 steps. If you genuinely cannot judge a dimension, give null rather than guessing 0.5.\n\n"
    "Boundary rules:\n"
    "- Tamarind, tomato, sumac, unripe mango and dried lime count as sour_citrus (fruit acids). Vinegar, kimchi, "
    "sauerkraut, yogurt and sour cream count as sour_ferment.\n"
    "- Fermentation funk (fish sauce, natto, doubanjiang) is scored on funky_ferment even when there is no "
    "sourness.\n"
    "- Sichuan pepper tingle is not scored on any dimension.\n"
    "- The burn of chili goes to chili_heat; the aroma of dried spice (e.g. smoked paprika) goes to "
    "warm_earthy_spice.\n\n"
    "Dimensions:\n"
    + "\n".join(f"- {d}: {DEFINITIONS[d]}" for d in DIMS)
    + "\n\nAnswer with one json object and nothing else, using exactly these 17 keys:\n"
    + _FORMAT
)

SYSTEM_PARAPHRASE = (
    "Task: give a flavour and texture profile for one dish, as an expert in sensory food science would for a "
    "recipe database. Output a single json object, nothing else, with exactly these 17 keys:\n"
    + _FORMAT
    + "\n\nWhat each key measures:\n"
    + "\n".join(f"- {d}: {DEFINITIONS_PARA[d]}" for d in DIMS)
    + "\n\nHow to score:\n"
    "- Think of the usual version of the dish as it is normally served, with its usual sauce, broth and garnish.\n"
    "- Use a single worldwide scale: 0.0 = not present at all, 1.0 = as extreme as any dish could reasonably be. "
    "Do not adjust the scale to the dish's own cuisine.\n"
    "- When a dish has several textures, rate the one a diner notices most in an ordinary bite.\n"
    "- Round to multiples of 0.05. Use null for a dimension you really cannot judge; do not default to 0.5.\n"
    "- Fruit acids (tamarind, tomato, sumac, green mango, dried lime) are sour_citrus; vinegar, kimchi, "
    "sauerkraut, yogurt and sour cream are sour_ferment.\n"
    "- Fermented funk such as fish sauce, natto or doubanjiang goes on funky_ferment even if nothing is sour.\n"
    "- The tingle of Sichuan pepper is not rated anywhere.\n"
    "- Chili burn belongs to chili_heat, while the smell of dried spices such as smoked paprika belongs to "
    "warm_earthy_spice."
)

USER_TEMPLATE = {
    "production": "Dish: {name}{variant}\nRegion: {region}{subregion}\nCourse: {meal_role}\n\nReturn the json object.",
    "paraphrase": "Please profile this dish.\nName: {name}{variant}\nCuisine: {region}{subregion}\n"
    "Served as: {meal_role}\n\nReply with the json object only.",
}
SYSTEM = {"production": SYSTEM_PRODUCTION, "paraphrase": SYSTEM_PARAPHRASE}


def _user_message(dish: dict, variant: str) -> str:
    v = (dish.get("variant_label") or "").strip()
    sub = (dish.get("subregion") or "").strip()
    return USER_TEMPLATE[variant].format(
        name=dish["canonical_name"].strip(),
        variant=f" ({v})" if v else "",
        region=dish["region"].strip(),
        subregion=f", {sub}" if sub and sub.lower() != "national" else "",
        meal_role=dish["meal_role"].strip(),
    )


def build_messages(dish: dict, variant: str) -> list[dict]:
    """System + one user message: a fresh context per dish. Catalog values are never included."""
    return [
        {"role": "system", "content": SYSTEM[variant]},
        {"role": "user", "content": _user_message(dish, variant)},
    ]


def prompt_hash(variant: str) -> str:
    return hashlib.sha256((SYSTEM[variant] + "\n---\n" + USER_TEMPLATE[variant]).encode("utf-8")).hexdigest()


def parse_values(text: str) -> dict:
    """Validate a model reply: all 17 keys, each a number in [0, 1] or null. Raises ValueError."""
    try:
        obj = json.loads(text)
    except (json.JSONDecodeError, TypeError) as exc:
        raise ValueError("reply is not valid JSON") from exc
    if not isinstance(obj, dict):
        raise ValueError("reply is not a JSON object")
    out = {}
    for d in DIMS:
        if d not in obj:
            raise ValueError(f"missing key {d}")
        v = obj[d]
        if v is None:
            out[d] = None
            continue
        if isinstance(v, bool) or not isinstance(v, int | float) or not math.isfinite(v):
            raise ValueError(f"{d} is not a number")
        if not 0.0 <= v <= 1.0:
            raise ValueError(f"{d} out of range")
        out[d] = float(v)
    return out
