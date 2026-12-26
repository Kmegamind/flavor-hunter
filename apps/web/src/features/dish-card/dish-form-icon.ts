/**
 * Dish-form icons (issue 285; AC-02-38; DESIGN 4.6 step 1, mapping signed off by the owner 2026-12-24). Each of the
 * 14 catalog `eat_format` values (AC-11-42) maps to one vendored Microsoft Fluent Emoji "Flat" SVG in
 * `public/dish-forms/` (MIT licence and sources in that folder). A value says how the dish is eaten, never its place.
 * Anything else (null before eat_format is published, a dessert or bread word, any unknown string) takes the plate.
 */

/** Where the vendored files are served from. */
export const DISH_FORMS_PATH = "/dish-forms";

/** `eat_format` -> Fluent Flat file name (DESIGN 4.6 table). */
export const EAT_FORMAT_ICONS: Readonly<Record<string, string>> = Object.freeze({
  rice_plate: "curry_rice_flat.svg",
  rice_cooked_in: "cooked_rice_flat.svg",
  noodle_soup: "steaming_bowl_flat.svg",
  noodles_tossed: "spaghetti_flat.svg",
  soup_stew_bowl: "pot_of_food_flat.svg",
  wrap_bread: "stuffed_flatbread_flat.svg",
  dumpling_bun: "dumpling_flat.svg",
  shared_pot: "fondue_flat.svg",
  pancake: "pancakes_flat.svg",
  rice_roll: "sushi_flat.svg",
  skewer_handheld: "oden_flat.svg",
  salad: "green_salad_flat.svg",
  plate: "fork_and_knife_with_plate_flat.svg",
  porridge: "bowl_with_spoon_flat.svg",
});

/** DESIGN 4.6 fallback: "else the plate icon (Fork and knife with plate)". */
export const PLATE_ICON = "fork_and_knife_with_plate_flat.svg";

/** True for one of the 14 values (own keys only, so `__proto__` or `toString` are not values). */
export function isEatFormat(value: string | null | undefined): value is string {
  return typeof value === "string" && Object.hasOwn(EAT_FORMAT_ICONS, value);
}

/** The icon URL for a dish's `eat_format`; the plate icon for null, undefined or any value outside the 14. */
export function dishFormIconSrc(eatFormat: string | null | undefined): string {
  const file = isEatFormat(eatFormat) ? EAT_FORMAT_ICONS[eatFormat] : PLATE_ICON;
  return `${DISH_FORMS_PATH}/${file}`;
}
