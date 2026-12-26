// The taste model (issue 242, docs/features/12-taste-model.md): profile state, event rules, filters and scoring.
// Pure and deterministic: no database, no network, no LLM. Every constant comes from ../config/taste-constants.
// Not wired into Today, Swipe or eligibility yet; the dietary floor (07) is passed in as `isEligible`.
export { AROMA_FAMILIES, aromaOf } from "./aroma";
export { createProfile, withVersionChoices, type CreateProfileInput } from "./profile";
export { DIM_CHIPS, applyAnswer, liveTasteEvents, replay, undo } from "./events";
export { adjustedPEaten, pEatenAdjustment } from "./familiarity";
export { CHINA_REGION, isHomeDish, pEaten, type PopularityRow } from "./p-eaten";
export { filterCandidate, isBitterLed } from "./filter";
export { closeness, overlap, similarity } from "./similarity";
export { scoreDish, slotStats, type SlotStats } from "./score";
export type {
  Anchor,
  Answer,
  Ceiling,
  Chip,
  CountryEatenAdjustment,
  DishScore,
  FilterContext,
  FilterReason,
  FilterResult,
  HiddenSlotValue,
  HiddenTag,
  ListAnswer,
  MoveTarget,
  TasteCatalog,
  TasteDish,
  TasteEvent,
  TasteProfile,
} from "./types";
