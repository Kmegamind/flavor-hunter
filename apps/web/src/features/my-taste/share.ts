import { OPEN_TO_ANYTHING } from "../../engine/templates/identity-tags";

/**
 * What tapping the identity card shares (AC-05-04): "I'm a {tag}, {tag} eater. Level {n} · {name} on Flavor Hunter."
 * Built only from the tags and the level, so nothing else a caller holds (email, rules, allergies, user id, homes,
 * even the display name) can reach the share sheet (AC-09-10 [privacy]). At most two tags are named; with one tag the
 * clause names that one, and with none (no profile yet) it is left out. The no-standout tag reads "I'm open to
 * anything.", and a tag starting with a vowel takes "an".
 */
export interface IdentityShareInput {
  readonly tags: readonly string[];
  readonly level: { readonly level: number; readonly name: string };
}

export function identityShareText({ tags, level }: IdentityShareInput): string {
  const named = tags.slice(0, 2);
  const levelLine = `Level ${level.level} · ${level.name} on Flavor Hunter.`;
  if (!named.length) return levelLine;
  if (named.length === 1 && named[0] === OPEN_TO_ANYTHING) return `I'm open to anything. ${levelLine}`;
  const article = /^[aeiou]/i.test(named[0]) ? "an" : "a";
  return `I'm ${article} ${named.join(", ")} eater. ${levelLine}`;
}

/** The share sheet's title. */
export const IDENTITY_SHARE_TITLE = "My taste on Flavor Hunter";
