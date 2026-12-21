/**
 * The annotation rubric (issue #95, feature 11, AC-11-21, AC-11-34; design in
 * docs/research/2026-12-17-17-dim-audit.md section 7b). Shown to raters on every dimension screen (since 2026-12-20
 * the band-and-rank method, band-rank.ts, shows each anchor at the band its score falls in), so it holds only
 * definitions and anchor foods, never a catalog value.
 *
 * Definitions follow the schema v2 dimension definitions (analysis/llm_consistency/prompt.py, the paraphrase wording
 * for people). Anchors: the seven from the v2 annotation rubric (Phase 3: four textures, three aromas) at 2 and 9 on
 * the 0-10 scale (0.2 and 0.9 there); the other nine are written here and must be frozen before rating starts.
 * Any change to a definition or anchor needs a new RUBRIC_VERSION, which is stored with every saved answer.
 *
 * Serving temperature is not a 0-10 scale: raters pick one of 5 categories (audit section 6), stored as its index.
 */

export const RUBRIC_VERSION = "annotation-rubric-v1";

export interface Anchor {
  /** Where the anchor food sits on the 0-10 scale. */
  readonly score: number;
  readonly example: string;
}

export interface AnnotationDimension {
  /** The catalog's dimension key (FLAVOUR_DIMENSIONS), stored in study_annotations.dimension. */
  readonly key: string;
  readonly label: string;
  readonly definition: string;
  readonly low: Anchor;
  readonly high: Anchor;
}

const anchors = (low: string, high: string) => ({ low: { score: 2, example: low }, high: { score: 9, example: high } });

/** The 0-10 dimensions, in the catalog's order (FLAVOUR_DIMENSIONS without serving_temp). */
export const ANNOTATION_DIMENSIONS: readonly AnnotationDimension[] = [
  {
    key: "sweet",
    label: "Sweet",
    definition: "How sugary the dish tastes when eaten.",
    ...anchors("Corn on the cob", "Cotton candy"),
  },
  {
    key: "salty",
    label: "Salty",
    definition: "How salty the dish tastes when eaten.",
    ...anchors("Plain boiled potatoes with a pinch of salt", "Anchovy fillets from a tin"),
  },
  {
    key: "sour_citrus",
    label: "Sour (fruit)",
    definition:
      "Sourness from fruit acids: lemon, lime, calamansi, tamarind, tomato, sumac, green mango, dried lime.",
    ...anchors("Guacamole with a squeeze of lime", "Unsweetened lemonade"),
  },
  {
    key: "sour_ferment",
    label: "Sour (vinegar or fermented)",
    definition: "Sourness from vinegar or lactic fermentation: vinegar, kimchi, sauerkraut, yogurt, sour cream.",
    ...anchors("Sourdough bread", "Sauerkraut straight from the jar"),
  },
  {
    key: "umami",
    label: "Umami",
    definition: "Savory depth from stock, aged cheese, soy sauce, fish sauce, tomato paste or mushrooms.",
    ...anchors("Clear chicken broth, lightly seasoned", "Aged Parmesan cheese"),
  },
  {
    key: "richness",
    label: "Richness",
    definition: "How much fat coats the mouth and fills you up. This is not thickness.",
    ...anchors("Lightly buttered toast", "Duck confit"),
  },
  {
    key: "chili_heat",
    label: "Chili heat",
    definition:
      "Burning heat from chili, black pepper, mustard or wasabi. The numbing of Sichuan pepper does not count: note it instead.",
    ...anchors("Mild tomato salsa", "A raw habanero slice"),
  },
  {
    key: "warm_earthy_spice",
    label: "Warm spice",
    definition:
      "Aroma of dried warm spices: cumin, coriander seed, cinnamon, clove, cardamom, star anise, nutmeg, turmeric, paprika, garam masala.",
    ...anchors("Apple pie", "Strong masala chai"),
  },
  {
    key: "herbaceous_green",
    label: "Herbs and greens",
    definition: "Aroma of leafy herbs and green plants: basil, cilantro, mint, parsley, dill, curry leaf, shiso.",
    ...anchors("Margherita pizza", "Basil pesto"),
  },
  {
    key: "allium_pungent",
    label: "Garlic and onion",
    definition:
      "The sharp bite of garlic, onion, shallot, leek, chive or scallion. Raw counts more than cooked; caramelized onion counts as sweet.",
    ...anchors("Chicken noodle soup", "Garlic aioli or toum"),
  },
  {
    key: "hardness",
    label: "Hardness",
    definition: "How much force the first bite with your back teeth needs.",
    ...anchors("A boiled hot dog", "A whole roasted almond"),
  },
  {
    key: "elasticity",
    label: "Springiness",
    definition:
      "How fully and how fast it bounces back after you press it halfway. Stretching that does not bounce back is not springiness.",
    ...anchors("A cube of cheddar cheese", "A gummy bear"),
  },
  {
    key: "fracturability",
    label: "Crispness",
    definition: "Whether it snaps or shatters at once, rather than bending or mashing first.",
    ...anchors("A soft-baked chewy cookie", "A potato chip"),
  },
  {
    key: "adhesiveness_viscosity",
    label: "Stickiness or thickness",
    definition:
      "For solids, how much effort it takes to clear from your teeth and palate; for liquids and sauces, how thick and clinging they are.",
    ...anchors("Steamed basmati rice", "Peanut butter"),
  },
  {
    key: "funky_ferment",
    label: "Funk",
    definition: "Strong fermented, aged or ammonia-like aroma: fish sauce, natto, stinky tofu, blue cheese, shrimp paste.",
    ...anchors("Caesar salad (anchovy in the dressing)", "Strong blue cheese"),
  },
  {
    key: "bitter",
    label: "Bitter",
    definition: "Bitterness: bitter melon, bitter greens, coffee, dark chocolate, char, hops.",
    ...anchors("An arugula salad", "Black espresso"),
  },
];

/** study_annotations.dimension for the serving temperature category. */
export const SERVING_TEMPERATURE_KEY = "serving_temperature";

/** Serving temperature as 5 categories (value = the index stored in study_annotations.value). */
export const SERVING_TEMPERATURES = [
  { value: 0, label: "Frozen" },
  { value: 1, label: "Chilled" },
  { value: 2, label: "Room temperature" },
  { value: 3, label: "Warm" },
  { value: 4, label: "Hot" },
] as const;

/** "How sure are you?", per dish. */
export const SURE_LEVELS = [
  { value: 1, label: "Guessing" },
  { value: 2, label: "Fairly sure" },
  { value: 3, label: "Sure" },
] as const;

export type SureLevel = (typeof SURE_LEVELS)[number]["value"];

/** The longest note a rater can leave on a dish (study_annotation_dishes.note). */
export const NOTE_MAX_LENGTH = 500;
