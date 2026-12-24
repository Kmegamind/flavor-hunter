// Types of the taste model (issue 242, docs/features/12-taste-model.md). The profile is plain JSON (AC-12-01) and
// keeps no averaged layer-1 value (AC-12-03); every event names a version row (AC-12-02).
import type { SlotName } from "../config/taste-constants";
import type { FlavourDimension, FlavourGrammar } from "../types";

/** What the taste engine reads from one catalog version row (structural: any row with these fields works). */
export interface TasteDish {
  /** Dish id `<concept>/<variant>` (AC-11-44). */
  readonly version_id: string;
  readonly concept_id: string;
  readonly country: string;
  readonly family: string;
  /** Layer 1: the 17 taste dims. */
  readonly dims: Readonly<Record<FlavourDimension, number>>;
  /** Layer 3: signature slot values, read as given (slot derivation is not part of issue 242). */
  readonly slots: Readonly<Record<SlotName, string>>;
  /** Ingredients with their `optional` flag, for the avoid-ingredient filter. */
  readonly flavour_grammar: FlavourGrammar;
  /** Layer-2 flavour-source strengths (0-1) by source name; a missing source is 0. Read by the tags (AC-12-19). */
  readonly flavour_sources?: Readonly<Record<string, number>>;
}

/** One slot value that defines a hidden tag (AC-12-20). */
export interface HiddenSlotValue {
  readonly slot: SlotName;
  readonly value: string;
}

/** A flavour-source condition: the dish's source strength S >= min. */
export interface SourceCondition {
  readonly family: string;
  readonly min: number;
}

/**
 * The dish condition of a tag rule (AC-12-19, Appendix A). A dish matches when every `match` slot equals, every
 * `match_any` slot is one of the listed values, no `match_not` slot is one of the listed values, and its `source`
 * strength reaches the minimum.
 */
export interface TagCondition {
  readonly match: Readonly<Partial<Record<SlotName, string>>>;
  readonly match_any?: Readonly<Partial<Record<SlotName, readonly string[]>>>;
  readonly match_not?: Readonly<Partial<Record<SlotName, readonly string[]>>>;
  readonly source?: SourceCondition;
}

/**
 * A tag the user hid ("Not right", AC-12-20), with the slot values that define it, so slotStats can apply V_NO
 * without the tag rules. `values` always drop. A tag with several allowed values on a slot also keeps its condition
 * in `by_evidence`: on those slots only the values its own evidence dishes (Crave or Would order, matching) have
 * drop, worked out from the answers each time the profile is read.
 */
export interface HiddenTag {
  readonly tag_id: string;
  readonly values: readonly HiddenSlotValue[];
  readonly by_evidence?: { readonly slots: readonly SlotName[]; readonly condition: TagCondition };
}

/** Version rows by `version_id`. */
export type TasteCatalog = ReadonlyMap<string, TasteDish>;

/** The answer scale shared by 01, 02, 03, 04 and 05. */
export type Answer = "crave" | "would_order" | "wouldnt_order" | "no_impression";
/** The answers that put a dish in a list (an `answers` entry). */
export type ListAnswer = "crave" | "would_order" | "wouldnt_order";
/** Where a dish can be moved in My dishes (05) or between the four recap piles (03, AC-03-33). */
export type MoveTarget = ListAnswer | "no_impression";

/** Reason chips; only on a Wouldn't order answer (feature 12, "Answer scale"). */
export type Chip =
  | { readonly kind: "too_much"; readonly dim: FlavourDimension }
  | { readonly kind: "avoid_ingredient"; readonly ingredient: string }
  | { readonly kind: "dont_show_again" }
  | { readonly kind: "not_my_version"; readonly other_version_id: string };

/** Every user event the profile learns from (AC-12-02: always on a version id). */
export type TasteEvent =
  | { readonly kind: "answer"; readonly version_id: string; readonly answer: Answer; readonly chips?: readonly Chip[] }
  | { readonly kind: "favourite" | "eat_this" | "cooked" | "saved"; readonly version_id: string }
  | { readonly kind: "list_move"; readonly version_id: string; readonly to: MoveTarget };

/**
 * A learned ceiling on one dim: its value and the dish that set it (AC-12-01). `rule` and `prev` keep how it was
 * built (a chip set it, AC-12-05, or a loved dish lifted it, AC-12-22), so a later change of that dish's answer can
 * take its step out again.
 */
export interface Ceiling {
  readonly value: number;
  readonly set_by: string;
  readonly rule: "chip" | "lift";
  readonly prev: Ceiling | null;
}

export interface Anchor {
  readonly version_id: string;
  readonly weight: number;
}

/**
 * Personal P(eaten) adjustment for one country (AC-12-06, AC-12-07): a multiplier per family that has had a
 * signal, and one for every other family of the country.
 */
export interface CountryEatenAdjustment {
  readonly families: Readonly<Record<string, number>>;
  readonly other_families: number;
}

/** The one profile state of a user (AC-12-01). */
export interface TasteProfile {
  readonly home_countries: readonly string[];
  /** Home country -> 17-dim offsets vs all countries. A reference for display and analytics only; never scored. */
  readonly region_baseline: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly anchors: readonly Anchor[];
  /** version_id -> answer value (V_CRAVE, V_LIKE or V_NO). */
  readonly answers: Readonly<Record<string, number>>;
  /** Dims with no key have no ceiling. */
  readonly ceilings: Readonly<Partial<Record<FlavourDimension, Ceiling>>>;
  readonly avoid_ingredients: readonly string[];
  readonly downranked: readonly string[];
  readonly excluded: readonly string[];
  /** Country -> adjustment. A country with no key has adjustment 1. */
  readonly p_eaten_adj: Readonly<Record<string, CountryEatenAdjustment>>;
  /** concept_id -> the version the user knows. */
  readonly version_choice: Readonly<Record<string, string>>;
  /** Tags the user hid (AC-12-20); each defining slot value's C drops by V_NO once in slotStats. */
  readonly hidden_tags: readonly HiddenTag[];
}

export type FilterReason = "dietary" | "avoid_ingredient" | "ceiling" | "excluded" | "answered" | "bitter_gate";
export type FilterResult = { readonly keep: true } | { readonly keep: false; readonly reason: FilterReason };

export interface FilterContext {
  readonly catalog: TasteCatalog;
  /** The shared server-side eligibility function (07). The taste engine never decides dietary safety itself. */
  readonly isEligible: (dish: TasteDish) => boolean;
  /** The surface the candidate is for; the AC-12-15 bitter gate applies on "today" only. */
  readonly surface?: "today" | "swipe";
}

export interface DishScore {
  readonly score: number;
  readonly nearest_loved: number;
  readonly combination: number;
  readonly penalty: number;
}
