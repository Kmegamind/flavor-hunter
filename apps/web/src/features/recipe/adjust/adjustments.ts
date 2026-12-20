/**
 * Recipe changes (issue 102; docs/features/08-ai.md AC-08-17; DESIGN 6.4 item 4), shared by the Recipe screen and
 * the server. A change is a quick chip or the user's own words from "Change anything…". The applied changes are a
 * list, stored in recipe_state.adjustments for that dish for the day, and sent with every recipe request.
 *
 * "Original way" is not a change: it removes every applied change and brings back the recipe as written first.
 * Pure: no I/O, safe on both sides.
 */

/** The chips that apply a change, with the instruction each one gives the recipe writer. */
export const ADJUSTMENT_CHIPS = {
  quicker: { label: "Quicker", instruction: "Make it quicker: fewer steps and shortcuts, less total time." },
  vegetarian: { label: "Vegetarian", instruction: "Make it vegetarian: no meat, poultry, fish or seafood." },
  less_oil: { label: "Less oil", instruction: "Use less oil and fat." },
  air_fryer: { label: "Air fryer", instruction: "Cook it in an air fryer where the method allows." },
  for_4: { label: "For 4 people", instruction: "Write it for 4 servings." },
} as const;

export type AdjustmentChip = keyof typeof ADJUSTMENT_CHIPS;

export type Adjustment =
  | { readonly kind: "chip"; readonly chip: AdjustmentChip }
  | { readonly kind: "text"; readonly text: string };

export type QuickChipId = "original" | AdjustmentChip;

/** The quick chips under "Change anything…", in the order of the spec. */
export const QUICK_CHIPS: readonly { readonly id: QuickChipId; readonly label: string }[] = [
  { id: "original", label: "Original way" },
  ...(Object.keys(ADJUSTMENT_CHIPS) as AdjustmentChip[]).map((id) => ({ id, label: ADJUSTMENT_CHIPS[id].label })),
];

/** At most this many changes at once. */
export const MAX_ADJUSTMENTS = 6;
/** The longest "Change anything…" text, in characters. */
export const MAX_CHANGE_TEXT = 120;

/** The user's words, trimmed with inner spaces collapsed, or null when empty or too long. */
export function parseChangeText(text: string): string | null {
  const t = text.trim().replace(/\s+/g, " ");
  return t === "" || t.length > MAX_CHANGE_TEXT ? null : t;
}

export function isAdjustmentChip(value: unknown): value is AdjustmentChip {
  return typeof value === "string" && Object.hasOwn(ADJUSTMENT_CHIPS, value);
}

/** What the applied chip says: the chip's label, or the user's words. */
export function adjustmentLabel(a: Adjustment): string {
  return a.kind === "chip" ? ADJUSTMENT_CHIPS[a.chip].label : a.text;
}

export function sameAdjustment(a: Adjustment, b: Adjustment): boolean {
  if (a.kind === "chip") return b.kind === "chip" && a.chip === b.chip;
  return b.kind === "text" && a.text.toLowerCase() === b.text.toLowerCase();
}

/** One change from untrusted JSON, normalised, or null. */
export function parseAdjustment(value: unknown): Adjustment | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort().join(",");
  if (record.kind === "chip" && keys === "chip,kind" && isAdjustmentChip(record.chip)) {
    return { kind: "chip", chip: record.chip };
  }
  if (record.kind === "text" && keys === "kind,text" && typeof record.text === "string") {
    const text = parseChangeText(record.text);
    return text === null ? null : { kind: "text", text };
  }
  return null;
}

/** A list of changes from untrusted JSON (request body or stored row), or null when anything in it is wrong. */
export function parseAdjustments(value: unknown): Adjustment[] | null {
  if (!Array.isArray(value) || value.length > MAX_ADJUSTMENTS) return null;
  const out: Adjustment[] = [];
  for (const item of value) {
    const a = parseAdjustment(item);
    if (a === null || out.some((b) => sameAdjustment(a, b))) return null;
    out.push(a);
  }
  return out;
}
