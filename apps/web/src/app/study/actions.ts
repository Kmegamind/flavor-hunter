"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { consentToStudy, STUDY_COOKIE, STUDY_COOKIE_MAX_AGE_S, withdrawFromStudy } from "@/server/study/study";
import { appStudyStore } from "@/server/study/supabase-store";

import { STUDY_PATHS, withAnnotate } from "./paths";

/** What the study forms show: nothing yet, or an error line (success redirects). Actions ignore the previous state. */
export type StudyActionState = { status: "idle" | "error" };

/**
 * "I agree" (AC-11-29): the first study write. Creates the participant (or keeps the one this browser already has),
 * remembers the study id in an http-only cookie and opens the study.
 */
export async function agreeToStudy(): Promise<StudyActionState> {
  const failed = await consent();
  if (failed) return failed;
  redirect(STUDY_PATHS.start);
}

/** "I agree" from the annotation link (issue #95): the same consent, then the questions lead on to annotation. */
export async function agreeToAnnotate(): Promise<StudyActionState> {
  const failed = await consent();
  if (failed) return failed;
  redirect(withAnnotate(STUDY_PATHS.start));
}

async function consent(): Promise<StudyActionState | null> {
  const jar = await cookies();
  try {
    const studyId = await consentToStudy(appStudyStore(), jar.get(STUDY_COOKIE)?.value);
    jar.set(STUDY_COOKIE, studyId, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: STUDY_PATHS.consent,
      maxAge: STUDY_COOKIE_MAX_AGE_S,
    });
  } catch (err) {
    console.error("study consent failed:", err instanceof Error ? err.message : err);
    return { status: "error" };
  }
  return null;
}

/** "Withdraw and delete my answers" (AC-11-33): deletes every study row of this browser's study id. */
export async function withdrawStudy(): Promise<StudyActionState> {
  const jar = await cookies();
  try {
    await withdrawFromStudy(appStudyStore(), jar.get(STUDY_COOKIE)?.value);
  } catch (err) {
    console.error("study withdraw failed:", err instanceof Error ? err.message : err);
    return { status: "error" };
  }
  jar.delete({ name: STUDY_COOKIE, path: STUDY_PATHS.consent });
  redirect(STUDY_PATHS.withdrawn);
}
