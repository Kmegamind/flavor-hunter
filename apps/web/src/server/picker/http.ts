import "server-only";

import { json, readBody, UUID } from "../feedback/http";
import {
  listIngredients,
  listVersions,
  pickIngredient,
  pickVersion,
  undoVersionPick,
  type Outcome,
  type PickerDeps,
  type PickerError,
} from "./picker";

/**
 * Route handlers of the shared picker (issue 282; see ./picker.ts). Every route is POST with a JSON body:
 *
 *   /api/picker/ingredients    `{ versionId }`                   the ingredient rows of that dish (AC-12-32)
 *   /api/picker/ingredient     `{ versionId, term, ingredient }` store the tapped row's terms as skip terms (AC-07-26)
 *   /api/picker/versions       `{ versionId }`                   the other versions that pass the rules (AC-12-30)
 *   /api/picker/version        `{ versionId, pickedVersionId }`  store the version choice (AC-11-54)
 *   /api/picker/undo-version   `{ choiceId }`                    Undo of a version pick (AC-02-36)
 */

/** A dish id as the catalog writes it (the same bound as every dish id column). */
const isDishId = (v: unknown): v is string => typeof v === "string" && v.trim() !== "" && v.length <= 100;
const isTerm = (v: unknown): v is string => typeof v === "string" && v.trim() !== "" && v.length <= 200;

const STATUS: Readonly<Record<PickerError, number>> = { unauthorized: 401, not_found: 404, not_allowed: 422 };

async function respond<T>(run: () => Promise<Outcome<T, PickerError>>): Promise<Response> {
  try {
    const outcome = await run();
    return outcome.ok ? json({ result: outcome.result }) : json({ error: outcome.error }, STATUS[outcome.error]);
  } catch (err) {
    // Server log only; the client never sees internals.
    console.error("picker request failed", err instanceof Error ? err.message : err);
    return json({ error: "picker_unavailable" }, 503);
  }
}

async function sessionUser(deps: PickerDeps): Promise<string | null> {
  return deps.eligibility.sessionUserId();
}

export async function ingredientsResponse(request: Request, deps: PickerDeps): Promise<Response> {
  const userId = await sessionUser(deps);
  if (!userId) return json({ error: "unauthorized" }, 401);
  const body = await readBody(request);
  if (!isDishId(body?.versionId)) return json({ error: "bad_request" }, 400);
  const versionId = body.versionId;
  return respond(() => listIngredients(deps, userId, versionId));
}

export async function pickIngredientResponse(request: Request, deps: PickerDeps): Promise<Response> {
  const userId = await sessionUser(deps);
  if (!userId) return json({ error: "unauthorized" }, 401);
  const body = await readBody(request);
  if (!isDishId(body?.versionId) || !isTerm(body?.term)) return json({ error: "bad_request" }, 400);
  if (body.ingredient !== undefined && !isTerm(body.ingredient)) return json({ error: "bad_request" }, 400);
  const input = { versionId: body.versionId, term: body.term, ingredient: body.ingredient as string | undefined };
  return respond(() => pickIngredient(deps, userId, input));
}

export async function versionsResponse(request: Request, deps: PickerDeps): Promise<Response> {
  const userId = await sessionUser(deps);
  if (!userId) return json({ error: "unauthorized" }, 401);
  const body = await readBody(request);
  if (!isDishId(body?.versionId)) return json({ error: "bad_request" }, 400);
  const versionId = body.versionId;
  return respond(() => listVersions(deps, userId, versionId));
}

export async function pickVersionResponse(request: Request, deps: PickerDeps): Promise<Response> {
  const userId = await sessionUser(deps);
  if (!userId) return json({ error: "unauthorized" }, 401);
  const body = await readBody(request);
  if (!isDishId(body?.versionId) || !isDishId(body?.pickedVersionId)) return json({ error: "bad_request" }, 400);
  const input = { versionId: body.versionId, pickedVersionId: body.pickedVersionId };
  return respond(() => pickVersion(deps, userId, input));
}

export async function undoVersionResponse(request: Request, deps: PickerDeps): Promise<Response> {
  const userId = await sessionUser(deps);
  if (!userId) return json({ error: "unauthorized" }, 401);
  const choiceId = (await readBody(request))?.choiceId;
  if (typeof choiceId !== "string" || !UUID.test(choiceId)) return json({ error: "bad_request" }, 400);
  return respond(() => undoVersionPick(deps, userId, choiceId));
}
