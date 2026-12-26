import "server-only";

import { SWIPE_ACTION_KINDS } from "../../engine/swipe/apply";
import { BATCH_SIZE } from "../../engine/swipe/batch";
import { PICKS_REFRESHED_CHOICES, type PicksRefreshedChoice } from "../../features/swipe/refreshed/model";
import { SHARED_ANSWERS } from "../taste/taste-input";
import {
  getSwipeState,
  recordDetailOpened,
  recordPicksRefreshedChoice,
  recordSwipe,
  SWIPE_INPUTS,
  SwipeError,
  undoLastSwipe,
  type SwipeAnswerKind,
  type SwipeDeps,
  type SwipeInput,
  type SwipeState,
} from "./swipe";

/**
 * HTTP handlers for Swipe (issue #72), used by the route handlers in src/app/api/swipe/:
 *
 *   GET  /api/swipe          the batch in progress or a new one (`kind: "batch"`), `applied` with the Picks Refreshed
 *                            data, or `out_of_cards`
 *   POST /api/swipe/actions  `{ batchId, position, action, input }`: one swipe on the next card (1-based position)
 *   POST /api/swipe/undo     `{ batchId }`: undo the last swipe of the batch in progress
 *   POST /api/swipe/detail   `{ batchId, position }`: the detail sheet of that card opened (`swipe_detail_opened`,
 *                            issue #81); 204, nothing to read back
 *   POST /api/swipe/refreshed  `{ choice }`: the answer to the Picks Refreshed sheet (`picks_refreshed_choice`,
 *                            issue #82); 204
 *
 * Errors: 400 bad request, 401 signed out, 409 when the batch or card is no longer the current one (another tab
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
      return json({ error: error.code, message: error.message }, error.code === "signed_out" ? 401 : 409);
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
  if (typeof position !== "number" || !Number.isInteger(position) || position < 1 || position > BATCH_SIZE) {
    return badRequest(`position must be a whole number from 1 to ${BATCH_SIZE}`);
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
  return respond(() => undoLastSwipe(deps, { batchId }));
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
  if (typeof position !== "number" || !Number.isInteger(position) || position < 1 || position > BATCH_SIZE) {
    return badRequest(`position must be a whole number from 1 to ${BATCH_SIZE}`);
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
