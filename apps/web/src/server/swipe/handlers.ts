import "server-only";

import { SWIPE_ACTION_KINDS } from "../../engine/swipe/apply";
import { TASTE_CONSTANTS as K } from "../../engine/config/taste-constants";
import { PICKS_REFRESHED_CHOICES, type PicksRefreshedChoice } from "../../features/swipe/refreshed/model";
import { SHARED_ANSWERS } from "../taste/taste-input";
import {
  finishBatch,
  getSwipeState,
  recordDetailOpened,
  recordPicksRefreshedChoice,
  recordSwipe,
  SWIPE_INPUTS,
  SwipeError,
  undoLastSwipe,
  type RecapAnswerInput,
  type SwipeAnswerKind,
  type SwipeDeps,
  type SwipeInput,
  type SwipeState,
} from "./swipe";

/**
 * The most cards a batch holds: an onboarding batch with every replacement (AC-01-24; the database checks the same,
 * supabase/migrations/20261227440000_swipe_onboarding_replacements.sql). A later batch has SWIPE_BATCH_SIZE.
 */
const MAX_BATCH_CARDS = K.ONBOARDING_CARDS + K.ONBOARDING_REPLACEMENTS_MAX;

/**
 * HTTP handlers for Swipe (issue #72), used by the route handlers in src/app/api/swipe/:
 *
 *   GET  /api/swipe          the batch in progress or a new one (`kind: "batch"`), `applied` with the Picks Refreshed
 *                            data, or `out_of_cards`
 *   POST /api/swipe/actions  `{ batchId, position, action, input }`: one swipe on the next card (1-based position)
 *   POST /api/swipe/undo     `{ batchId, position }`: undo that card's swipe while it is the last one of the batch in
 *                            progress; a repeat changes nothing (AC-03-38)
 *   POST /api/swipe/done     `{ batchId, answers }`: "Done" on the batch recap applies the final answers (issue 249,
 *                            AC-03-17); answers `applied` with the Picks Refreshed data
 *   POST /api/swipe/detail   `{ batchId, position }`: the detail sheet of that card opened (`swipe_detail_opened`,
 *                            issue #81); 204, nothing to read back
 *   POST /api/swipe/refreshed  `{ choice }`: the answer to the Picks Refreshed sheet (`picks_refreshed_choice`,
 *                            issue #82); 204
 *
 * Errors: 400 bad request (also a Done whose answers do not fit the batch), 401 signed out, 409 when the batch or card is no longer the current one (another tab
 * moved on, the batch was applied, or there is nothing to undo); the client reloads with GET.
 */

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function respond(run: () => Promise<SwipeState>): Promise<Response> {
  try {
    return json(await run());
  } catch (error) {
    if (error instanceof SwipeError) {
      const status = error.code === "signed_out" ? 401 : error.code === "invalid" ? 400 : 409;
      return json({ error: error.code, message: error.message }, status);
    }
    throw error;
  }
}

const badRequest = (message: string) => json({ error: "bad_request", message }, 400);

export function swipeStateResponse(deps: SwipeDeps): Promise<Response> {
  return respond(() => getSwipeState(deps));
}

export async function swipeActionResponse(request: Request, deps: SwipeDeps): Promise<Response> {
  const body = await readBody(request);
  if (body === null) return badRequest("expected a JSON object");
  const { batchId, position, action, input } = body;
  if (typeof batchId !== "string" || !UUID.test(batchId)) return badRequest("batchId must be a uuid");
  if (typeof position !== "number" || !Number.isInteger(position) || position < 1 || position > MAX_BATCH_CARDS) {
    return badRequest(`position must be a whole number from 1 to ${MAX_BATCH_CARDS}`);
  }
  // The shared scale (AC-03-31) and, until issue 248 ships the new card, the old buttons (mapped onto it, owner answer 4).
  const actions: readonly string[] = [...SHARED_ANSWERS, ...SWIPE_ACTION_KINDS];
  if (typeof action !== "string" || !actions.includes(action)) {
    return badRequest(`action must be one of ${actions.join(", ")}`);
  }
  if (!(SWIPE_INPUTS as readonly unknown[]).includes(input)) return badRequest(`input must be one of ${SWIPE_INPUTS.join(", ")}`);
  return respond(() =>
    recordSwipe(deps, { batchId, position, action: action as SwipeAnswerKind, input: input as SwipeInput }),
  );
}

export async function swipeUndoResponse(request: Request, deps: SwipeDeps): Promise<Response> {
  const body = await readBody(request);
  const batchId = body?.batchId;
  if (typeof batchId !== "string" || !UUID.test(batchId)) return badRequest("batchId must be a uuid");
  // The card whose swipe is undone, so a retry that lands twice undoes it once (AC-03-38, issue 329).
  const position = body?.position;
  if (typeof position !== "number" || !Number.isInteger(position) || position < 1 || position > MAX_BATCH_CARDS) {
    return badRequest(`position must be a whole number from 1 to ${MAX_BATCH_CARDS}`);
  }
  return respond(() => undoLastSwipe(deps, { batchId, position }));
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const shortString = (v: unknown, max = 100): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

/** One recap answer from the request body, or null when it is not one (types and sizes only; finishBatch decides the rest). */
function recapAnswer(value: unknown): RecapAnswerInput | null {
  if (!isRecord(value)) return null;
  const { position, action, chips = [], wantToEat = false, skipTerms = [], versionId } = value;
  if (typeof position !== "number" || !Number.isInteger(position) || position < 1 || position > MAX_BATCH_CARDS) return null;
  if (!shortString(action, 40)) return null;
  if (!Array.isArray(chips) || chips.length > 5 || !chips.every((c) => shortString(c, 40))) return null;
  if (typeof wantToEat !== "boolean") return null;
  if (!Array.isArray(skipTerms) || skipTerms.length > 20) return null;
  if (!skipTerms.every((t) => isRecord(t) && shortString(t.term) && shortString(t.ingredient, 200))) return null;
  if (versionId !== undefined && !shortString(versionId)) return null;
  return {
    position,
    action,
    chips: chips as string[],
    wantToEat,
    skipTerms: (skipTerms as { term: string; ingredient: string }[]).map((t) => ({ term: t.term, ingredient: t.ingredient })),
    ...(versionId !== undefined ? { versionId: versionId as string } : {}),
  };
}

export async function swipeDoneResponse(request: Request, deps: SwipeDeps): Promise<Response> {
  const body = await readBody(request);
  if (body === null) return badRequest("expected a JSON object");
  const { batchId, answers } = body;
  if (typeof batchId !== "string" || !UUID.test(batchId)) return badRequest("batchId must be a uuid");
  if (!Array.isArray(answers) || answers.length > MAX_BATCH_CARDS) return badRequest(`answers must be a list of at most ${MAX_BATCH_CARDS}`);
  const parsed = answers.map(recapAnswer);
  if (parsed.some((a) => a === null)) return badRequest("an answer is not { position, action, chips, wantToEat, skipTerms }");
  return respond(() => finishBatch(deps, { batchId, answers: parsed as RecapAnswerInput[] }));
}

export async function swipeRefreshedChoiceResponse(request: Request, deps: SwipeDeps): Promise<Response> {
  const body = await readBody(request);
  const choice = body?.choice;
  if (!(PICKS_REFRESHED_CHOICES as readonly unknown[]).includes(choice)) {
    return badRequest(`choice must be one of ${PICKS_REFRESHED_CHOICES.join(", ")}`);
  }
  try {
    await recordPicksRefreshedChoice(deps, { choice: choice as PicksRefreshedChoice });
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof SwipeError) {
      return json({ error: error.code, message: error.message }, error.code === "signed_out" ? 401 : 409);
    }
    throw error;
  }
}

export async function swipeDetailResponse(request: Request, deps: SwipeDeps): Promise<Response> {
  const body = await readBody(request);
  if (body === null) return badRequest("expected a JSON object");
  const { batchId, position } = body;
  if (typeof batchId !== "string" || !UUID.test(batchId)) return badRequest("batchId must be a uuid");
  if (typeof position !== "number" || !Number.isInteger(position) || position < 1 || position > MAX_BATCH_CARDS) {
    return badRequest(`position must be a whole number from 1 to ${MAX_BATCH_CARDS}`);
  }
  try {
    await recordDetailOpened(deps, { batchId, position });
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof SwipeError) {
      return json({ error: error.code, message: error.message }, error.code === "signed_out" ? 401 : 409);
    }
    throw error;
  }
}
