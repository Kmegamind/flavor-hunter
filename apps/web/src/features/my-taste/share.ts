/**
 * What tapping the identity card shares (AC-05-04, revised 2026-12-23): "My taste: {tag}, {tag}. Level {n} · {name} on
 * Flavor Hunter." Built only from the tags and the level, so nothing else a caller holds (email, rules, allergies, user
 * id, homes) can reach the share sheet (AC-09-10 [privacy]). At most two taste-profile tags are named (they name the
 * food, never the person, AC-05-28); with none the tag part is left out.
 */
export interface IdentityShareInput {
  readonly tags: readonly string[];
  readonly level: { readonly level: number; readonly name: string };
}

export function identityShareText({ tags, level }: IdentityShareInput): string {
  const named = tags.slice(0, 2);
  const levelLine = `Level ${level.level} · ${level.name} on Flavor Hunter.`;
  if (!named.length) return levelLine;
  return `My taste: ${named.join(", ")}. ${levelLine}`;
}

/** The share sheet's title. */
export const IDENTITY_SHARE_TITLE = "My taste on Flavor Hunter";
