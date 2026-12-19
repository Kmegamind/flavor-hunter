/**
 * What tapping the identity card shares (AC-05-04): "I'm a {tag}, {tag} eater. Level {n} · {name} on Flavor Hunter."
 * Built only from the tags and the level, so nothing else a caller holds (email, rules, allergies, user id, homes,
 * even the display name) can reach the share sheet (AC-09-10 [privacy]). At most two tags are named; with one tag the
 * clause names that one, and with none (no profile yet) it is left out.
 */
export interface IdentityShareInput {
  readonly tags: readonly string[];
  readonly level: { readonly level: number; readonly name: string };
}

export function identityShareText({ tags, level }: IdentityShareInput): string {
  const named = tags.slice(0, 2);
  const levelLine = `Level ${level.level} · ${level.name} on Flavor Hunter.`;
  return named.length ? `I'm a ${named.join(", ")} eater. ${levelLine}` : levelLine;
}

/** The share sheet's title. */
export const IDENTITY_SHARE_TITLE = "My taste on Flavor Hunter";
