/**
 * The signed-off dish-form icon table of DESIGN 4.6 step 1 (owner 2026-12-24, issue 233; decisions.md 2026-12-24),
 * copied here as the spec the tests check the code against (issue #285, AC-02-38). This is the expected value, not
 * the enum: the 14 `eat_format` values themselves are read from the pipeline (see dish-form-icon.test.ts).
 */
export const DESIGN_EAT_FORMAT_ICONS: Readonly<Record<string, string>> = {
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
};

/** DESIGN 4.6 fallback: "else the plate icon (Fork and knife with plate)". */
export const DESIGN_PLATE_ICON = "fork_and_knife_with_plate_flat.svg";

/**
 * Where the vendored Fluent Flat SVGs are served from (issue #233 "Files likely touched": apps/web/public/dish-forms/).
 * A tile's image `src` contains `${DISH_FORMS_URL}/<file>` (possibly URL-encoded inside a next/image URL).
 */
export const DISH_FORMS_URL = "/dish-forms";

/** The `src` of an image, decoded, so a next/image URL (`/_next/image?url=%2Fdish-forms%2F...`) reads plainly. */
export function decodedSrc(img: Element): string {
  return decodeURIComponent(img.getAttribute("src") ?? "");
}
