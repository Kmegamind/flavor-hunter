import type { Segment } from "../../engine/today/rank-today";
import type { TodayPickView } from "../../server/today/picks";

/**
 * The shared picker from the browser (issue 282): POST /api/picker/* (src/server/picker/). Each call throws on a
 * network failure or a non-2xx answer. Used by How was it? (04) now, and the Swipe recap (03) and the Today card menu
 * (02) later.
 */

/** One ingredient row (AC-12-32): the ingredient as the catalog writes it and the term(s) a pick stores. */
export interface IngredientOptionView {
  readonly ingredient: string;
  readonly term: string;
  /** Every term the pick writes (two lexicon groups: both, S4); the server maps the term again. */
  readonly terms?: readonly string[];
  readonly optional: boolean;
}

/** One other version that passes the user's rules (AC-12-30). */
export interface VersionOptionView {
  readonly versionId: string;
  readonly name: string;
  readonly variantLabel: string | null;
  /**
   * The version note (AC-11-59), shown as the row's footnote subtitle (DESIGN 5.9a); null when the version has none.
   * The server always sends it; optional for stand-ins built before issue 300.
   */
  readonly versionNote?: string | null;
}

export interface PickerApi {
  ingredients(versionId: string): Promise<readonly IngredientOptionView[]>;
  versions(versionId: string): Promise<readonly VersionOptionView[]>;
  /**
   * Stores the tapped row's terms as skip terms (AC-07-26, AC-12-32); `ingredient` names the row, so two rows sharing a
   * first term stay apart. `term` in the answer is the first term stored.
   */
  pickIngredient(versionId: string, term: string, ingredient: string): Promise<{ term: string }>;
  /**
   * Stores the version choice (AC-11-54); `choiceId` is what Undo needs. From a Today card pass its slot, segment and
   * session: `pick` is then the picked version's card as the server built it (AC-02-36), which the card shows as is.
   */
  pickVersion(
    versionId: string,
    pickedVersionId: string,
    card?: { readonly slot: number; readonly segment: Segment; readonly sessionId: string },
  ): Promise<{ choiceId: string; pick?: TodayPickView | null }>;
  /**
   * Undo of a version pick (AC-02-36). From a Today card pass the version it showed before the pick and the card's
   * slot, segment and session: the answer's `pick` is then that version's card re-checked by the server, or null when
   * a rule now excludes it (AC-07-17, AC-07-18) [safety]; the card shows exactly that, never a remembered copy.
   */
  undoVersion(
    choiceId: string,
    card?: { readonly versionId: string; readonly slot: number; readonly segment: Segment; readonly sessionId: string },
  ): Promise<void | { pick: TodayPickView | null }>;
}

/** The name a version is shown by: the dish name with its variant label (as on a card, AC-02-14). */
export function versionName(v: Pick<VersionOptionView, "name" | "variantLabel">): string {
  return v.variantLabel ? `${v.name} (${v.variantLabel})` : v.name;
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return ((await response.json()) as { result: T }).result;
}

export const pickerApi: PickerApi = {
  async ingredients(versionId) {
    return (await post<{ options: IngredientOptionView[] }>("/api/picker/ingredients", { versionId })).options;
  },
  async versions(versionId) {
    return (await post<{ options: VersionOptionView[] }>("/api/picker/versions", { versionId })).options;
  },
  async pickIngredient(versionId, term, ingredient) {
    const { term: stored } = await post<{ term: string }>("/api/picker/ingredient", { versionId, term, ingredient });
    return { term: stored };
  },
  async pickVersion(versionId, pickedVersionId, card) {
    const { choiceId, pick } = await post<{ choiceId: string; pick?: TodayPickView | null }>("/api/picker/version", {
      versionId,
      pickedVersionId,
      ...card,
    });
    return card ? { choiceId, pick: pick ?? null } : { choiceId };
  },
  async undoVersion(choiceId, card) {
    const { pick } = await post<{ pick?: TodayPickView | null }>("/api/picker/undo-version", { choiceId, ...card });
    if (card) return { pick: pick ?? null };
  },
};
