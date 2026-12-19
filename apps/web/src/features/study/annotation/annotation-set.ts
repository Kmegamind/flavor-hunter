/**
 * The 40 dishes of the human annotation study (issue #95, feature 11, AC-11-21, AC-11-34): the planned sample in
 * analysis/dim_audit/outputs/planned_human_annotation_sample_40.csv, each with a neutral one-line description
 * (what the dish is made of and how it is served; no taste, texture or temperature words, audit section 7b).
 *
 * The descriptions are part of the rubric: freeze them with RUBRIC_VERSION before rating starts. Names, variants
 * and places come from the catalog, and only dishes eligible under the rater's own rules are shown.
 */

export interface AnnotationSetEntry {
  readonly dishId: string;
  readonly description: string;
}

export const ANNOTATION_SET: readonly AnnotationSetEntry[] = [
  { dishId: "SEU-IT-035/ref", description: "Cornmeal porridge topped with mushrooms." },
  { dishId: "EA-JP-049/ref", description: "Shaved ice with syrup poured over it." },
  { dishId: "NEU-NO-028/ref", description: "Trout cured for months, eaten with flatbread, potatoes and onion." },
  { dishId: "ME-TR-048/ref", description: "Small cubes of starch-and-sugar gel, dusted with powdered sugar." },
  { dishId: "EA-JP-013/ref", description: "A bowl of rice topped with tempura shrimp and vegetables and a soy-based sauce." },
  {
    dishId: "SA-IN-128/ref",
    description: "Hollow fried dough shells filled with potato and chickpeas and seasoned water, eaten in one bite.",
  },
  { dishId: "SA-IN-126/ref", description: "A thin tomato and tamarind broth with lentils, eaten with rice." },
  { dishId: "NEU-NO-029/ref", description: "Greenland shark meat cured and dried for months, served in small cubes." },
  { dishId: "SEU-IT-102/ref", description: "Lemon juice, sugar and water scraped into ice crystals." },
  {
    dishId: "EA-KR-002/ref",
    description: "Napa cabbage salted and packed with chili, garlic and fish sauce, then aged for weeks.",
  },
  { dishId: "ME-TR-056/ref", description: "Yogurt with cucumber, garlic and dried mint, served as a side." },
  { dishId: "SEA-MCL-020/ref", description: "A Lao stew of meat, eggplant, greens and herbs, thickened with rice." },
  { dishId: "ME-IR-038/ref", description: "Whole-wheat flatbread baked on a bed of pebbles." },
  {
    dishId: "AM-MX-041/ref",
    description: "Poultry stewed in a black sauce of charred chilies, with a filling of ground pork and egg.",
  },
  { dishId: "EA-CN-126/ref", description: "Shaved ice topped with fresh mango, condensed milk and mango syrup." },
  {
    dishId: "ME-IR-036/ref",
    description: "Thin rice-starch noodles set in a sugar and rosewater syrup, often with lime juice.",
  },
  {
    dishId: "SEU-FR-036/ref",
    description: "Thin bread dough baked with fromage blanc or cream, onions and bacon.",
  },
  {
    dishId: "EA-CN-052/ref",
    description: "Rice noodles in a river-snail broth with pickled bamboo shoots, peanuts and tofu skin.",
  },
  { dishId: "EA-KR-008/ref", description: "Ox-bone soup simmered for hours, served with rice, noodles and sliced beef." },
  {
    dishId: "SEA-MCL-013/ref",
    description: "A Cambodian vegetable soup with fish or pork, green papaya, pumpkin and toasted ground rice.",
  },
  { dishId: "AM-US-034/ref", description: "Cubes of raw tuna dressed with soy sauce and sesame oil, served over rice." },
  { dishId: "SEU-FR-021/ref", description: "Chicken braised with tomatoes, peppers and onions." },
  { dishId: "SEA-PH-029/ref", description: "Mung bean stew with pork, shrimp and greens." },
  {
    dishId: "SEU-IB-051/ref",
    description: "A smoked sausage of bread and poultry or game, fried and served with egg and potatoes.",
  },
  { dishId: "ME-LEV-015/ref", description: "White beans and lamb stewed in tomato, served with rice." },
  { dishId: "SA-OSA-046/ref", description: "Buckwheat dumplings filled with turnip greens and cheese, steamed or fried." },
  { dishId: "AF-SC-017/ref", description: "Dried fish stewed with okra, greens, tomato and palm oil." },
  {
    dishId: "NEU-CEE-053/ref",
    description: "Layers of potato, boiled egg and sausage baked under cultured cream.",
  },
  { dishId: "SEA-PH-007/ref", description: "Thin beef slices braised in soy sauce and calamansi juice with onion rings." },
  {
    dishId: "NEU-UK-026/ref",
    description: "A whole baked potato split open and filled with grated cheese and baked beans.",
  },
  { dishId: "AF-WA-019/ref", description: "Black-eyed pea stew in palm oil, served with fried plantain." },
  { dishId: "SEA-TH-013/ref", description: "Marinated chicken grilled over charcoal, eaten with glutinous rice and dipping sauces." },
  { dishId: "AF-EA-026/ref", description: "French fries cooked into an omelet." },
  { dishId: "SEA-MSI-017/ref", description: "A whole fish head stewed in curry with okra and eggplant." },
  { dishId: "AM-MX-057/ref", description: "Corn tortillas filled with slow-cooked beef tongue, onion and cilantro." },
  { dishId: "SEA-TH-050/ref", description: "Pork rib soup with lemongrass, galangal, lime leaves and herbs." },
  {
    dishId: "AM-CAM-001/ref",
    description: "Thick corn tortillas stuffed with cheese and refried beans, served with cabbage slaw and tomato sauce.",
  },
  { dishId: "SEU-GR-004/ref", description: "Skewered pork grilled and served with pita, tomato, onion and tzatziki." },
  {
    dishId: "AF-SC-024/ref",
    description: "Pounded cocoyam eaten with a yellow soup made with palm oil and limestone.",
  },
  { dishId: "AM-AND-017/ref", description: "Peanut soup with beef, vegetables and pasta, topped with fried potatoes." },
];
