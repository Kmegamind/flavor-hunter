/**
 * What "Share" on a Today card sends (AC-02-28): the dish name, its place and the one-line description, and nothing
 * else. No email, rules, allergies, safety notes, tags or ids (AC-09-10 [privacy]): the payload is built only from the
 * three fields below, so whatever else a caller holds cannot reach the share sheet.
 */
export interface ShareInput {
  readonly name: string;
  /** The place name from the places table (or the cuisine region when the dish has no place). */
  readonly place: string;
  /** The catalog's one-line description; empty when the catalog has none yet. */
  readonly description: string;
}

export interface SharePayload {
  readonly title: string;
  readonly text: string;
}

export function sharePayload({ name, place, description }: ShareInput): SharePayload {
  const line = description.trim();
  return {
    title: name,
    text: `${name}, from ${place}.${line ? ` ${line}` : ""}`,
  };
}

/**
 * Opens the system share sheet; where there is none, copies the text instead. Returns what happened, so the menu can
 * say "Copied". A share the user cancels is not an error.
 */
export async function shareDish(payload: SharePayload): Promise<"shared" | "copied" | "cancelled" | "failed"> {
  try {
    if (typeof navigator.share === "function") {
      await navigator.share({ title: payload.title, text: payload.text });
      return "shared";
    }
    await navigator.clipboard.writeText(payload.text);
    return "copied";
  } catch (error) {
    return error instanceof DOMException && error.name === "AbortError" ? "cancelled" : "failed";
  }
}
