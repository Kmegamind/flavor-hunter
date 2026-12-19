import "server-only";

import { logEvent, type EventStore, type LogEventDeps } from "../events/log-event";

/**
 * The rating study (issue #77, feature 11, AC-11-29 and AC-11-33). Raters have no app account: "I agree" on the
 * consent screen creates a participant with a random study id, kept in an http-only cookie so the session resumes.
 * Nothing is stored before "I agree". Withdrawing deletes the participant, and the database cascade deletes every
 * other study row with that id (ratings, annotations, events), so withdrawn raters never reach the analysis.
 *
 * Study tables are server-only (`fh:study` in supabase/migrations/20261219171000_study_tables.sql): the store is
 * built on the service-role client and every read or write is scoped to the one study id from the cookie.
 */

/** Cookie holding the rater's study id (http-only; the id is the only thing it carries). */
export const STUDY_COOKIE = "fh_study";
/** How long a rater can come back and resume: 90 days. */
export const STUDY_COOKIE_MAX_AGE_S = 90 * 24 * 60 * 60;

export interface StudyStore {
  /** Inserts a participant (consent_at = now) and returns its new random study id. */
  createParticipant(): Promise<string>;
  /** True when a participant with this id exists (a withdrawn one no longer does). */
  hasParticipant(studyId: string): Promise<boolean>;
  /** Deletes the participant; the cascade deletes every study row with its id. */
  deleteParticipant(studyId: string): Promise<void>;
  /** Study events, keyed by study id (logEvent's `userId` is the study id here). */
  events: EventStore;
}

/** A random (version 4) uuid, as gen_random_uuid() makes them. */
const STUDY_ID = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[ab89][a-f\d]{3}-[a-f\d]{12}$/;

/** The study id in a cookie value, lower-cased, or null when it is not a random uuid. */
export function parseStudyId(value: string | null | undefined): string | null {
  const id = value?.toLowerCase() ?? "";
  return STUDY_ID.test(id) ? id : null;
}

/** The study id of the rater behind a cookie value, or null when there is no such participant. */
export async function currentParticipant(
  store: StudyStore,
  cookieValue: string | null | undefined,
): Promise<string | null> {
  const id = parseStudyId(cookieValue);
  return id && (await store.hasParticipant(id)) ? id : null;
}

/**
 * "I agree" (AC-11-29): returns the rater's study id. A rater who already consented keeps theirs; anyone else gets a
 * new participant and one `study_started` event. If the event cannot be written the participant is deleted again,
 * so a failed consent leaves no row behind.
 */
export async function consentToStudy(
  store: StudyStore,
  cookieValue: string | null | undefined,
  deps: LogEventDeps = {},
): Promise<string> {
  const existing = await currentParticipant(store, cookieValue);
  if (existing) return existing;

  const studyId = await store.createParticipant();
  try {
    await logEvent(store.events, { userId: studyId, eventName: "study_started", props: { study_id: studyId } }, deps);
  } catch (err) {
    await store.deleteParticipant(studyId);
    throw err;
  }
  return studyId;
}

/** Withdraw (AC-11-33): deletes every study row of the rater behind the cookie. False when there was no study id. */
export async function withdrawFromStudy(store: StudyStore, cookieValue: string | null | undefined): Promise<boolean> {
  const id = parseStudyId(cookieValue);
  if (!id) return false;
  await store.deleteParticipant(id);
  return true;
}
