/**
 * The dishes of the band-and-rank annotation study (owner decision 2026-12-20, feature 11, AC-11-34): the one place
 * that says which dishes a rater annotates. Swap the ids here (and nowhere else) to change the set.
 *
 * The 20 dishes of analysis/annotation_v2/outputs/annotation_sample_20.csv (annotation v2 protocol,
 * docs/research/2026-12-20-annotation-v2-protocol.md), all taken from the 40-dish ANNOTATION_SET, whose neutral
 * one-line descriptions they reuse. A dish not in ANNOTATION_SET needs a description added there first (same rules,
 * frozen with the rubric).
 */
import { ANNOTATION_SET, type AnnotationSetEntry } from "./annotation-set";

export const STUDY_DISH_IDS: readonly string[] = [
  "AF-WA-019/ref",
  "AM-CAM-001/ref",
  "AM-MX-041/ref",
  "AM-US-034/ref",
  "EA-CN-052/ref",
  "EA-KR-008/ref",
  "SA-OSA-046/ref",
  "SEA-MCL-013/ref",
  "SEA-MCL-020/ref",
  "SEA-MSI-017/ref",
  "SEA-PH-007/ref",
  "SEA-TH-050/ref",
  "SEU-FR-036/ref",
  "SEU-GR-004/ref",
  "EA-CN-126/ref",
  "EA-JP-049/ref",
  "SEU-IT-102/ref",
  "EA-KR-002/ref",
  "SA-IN-126/ref",
  "NEU-NO-029/ref",
];

const BY_ID = new Map(ANNOTATION_SET.map((d) => [d.dishId, d]));

/** The study dishes with their descriptions, in STUDY_DISH_IDS order. */
export const STUDY_SET: readonly AnnotationSetEntry[] = STUDY_DISH_IDS.map((id) => {
  const entry = BY_ID.get(id);
  if (!entry) throw new Error(`study dish ${id} has no description in ANNOTATION_SET`);
  return entry;
});
