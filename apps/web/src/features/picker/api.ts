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
}

export interface PickerApi {
  ingredients(versionId: string): Promise<readonly IngredientOptionView[]>;
  versions(versionId: string): Promise<readonly VersionOptionView[]>;
  /** Stores the picked ingredient as skip terms (AC-07-26); `term` is the first term stored. */
  pickIngredient(versionId: string, term: string): Promise<{ term: string }>;
  /** Stores the version choice (AC-11-54); `choiceId` is what Undo needs. */
  pickVersion(versionId: string, pickedVersionId: string): Promise<{ choiceId: string }>;
  /** Undo of a version pick (AC-02-36). */
  undoVersion(choiceId: string): Promise<void>;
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
  async pickIngredient(versionId, term) {
    const { term: stored } = await post<{ term: string }>("/api/picker/ingredient", { versionId, term });
    return { term: stored };
  },
  async pickVersion(versionId, pickedVersionId) {
    const { choiceId } = await post<{ choiceId: string }>("/api/picker/version", { versionId, pickedVersionId });
    return { choiceId };
  },
  async undoVersion(choiceId) {
    await post("/api/picker/undo-version", { choiceId });
  },
};
