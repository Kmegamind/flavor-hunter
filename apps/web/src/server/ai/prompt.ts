import "server-only";

/**
 * Prompt builder for every AI call (AC-08-04): a prompt carries only what the task needs (dish facts, the user's
 * home places, favourites, rule names, hunger level), never the user's email, display name or user id.
 *
 * Three layers of protection, so a careless caller fails loudly instead of leaking:
 * 1. only the top-level fields of PromptContext are accepted;
 * 2. personal-data keys (email, name of the person, user id) are refused at any depth;
 * 3. every string value is checked for an email address and for the signed-in user's id, email and display name.
 * Errors name the field path, never the value.
 */

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** Catalog facts about one dish (name, place, grammar, top flavours, practicality, ...). */
export type DishFacts = { [key: string]: JsonValue };

export type PromptContext = {
  dishes?: DishFacts[];
  homePlaces?: string[];
  favourites?: string[];
  ruleNames?: string[];
  hungerLevel?: string;
};

/** Who is asking; used only to make sure none of it ends up in the prompt. */
export type PromptIdentity = {
  userId: string;
  email?: string | null;
  displayName?: string | null;
};

export type ChatMessage = { role: "system" | "user"; content: string };

export class PromptPrivacyError extends Error {
  constructor(path: string, why: string) {
    super(`prompt field ${path} ${why}`);
    this.name = "PromptPrivacyError";
  }
}

const ALLOWED_TOP_LEVEL = new Set<string>(["dishes", "homePlaces", "favourites", "ruleNames", "hungerLevel"]);

/** Keys that identify a person; compared after lower-casing and removing `_` and `-`. */
const FORBIDDEN_KEYS = new Set([
  "email",
  "emailaddress",
  "displayname",
  "username",
  "fullname",
  "firstname",
  "lastname",
  "userid",
  "uid",
  "user",
  "ownerid",
  "phone",
]);

const EMAIL_PATTERN = /[^\s@]+@[^\s@]+\.[^\s@]+/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Matches `needle` as a whole word (or words), case-insensitive, in any script. */
function wholeWordPattern(needle: string): RegExp {
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(needle)}($|[^\\p{L}\\p{N}])`, "iu");
}

function checkValue(value: unknown, path: string, identityPatterns: RegExp[]): void {
  if (typeof value === "string") {
    if (EMAIL_PATTERN.test(value)) throw new PromptPrivacyError(path, "looks like an email address");
    if (identityPatterns.some((p) => p.test(value))) {
      throw new PromptPrivacyError(path, "contains the user's id, email or display name");
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => checkValue(item, `${path}[${i}]`, identityPatterns));
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key.toLowerCase().replace(/[_-]/g, ""))) {
        throw new PromptPrivacyError(`${path}.${key}`, "is personal data and is not allowed in a prompt");
      }
      checkValue(child, `${path}.${key}`, identityPatterns);
    }
  }
}

/**
 * Builds the two chat messages for one AI call. `instructions` are fixed text written in code; `context` is the
 * per-user data and is checked as described above. Throws PromptPrivacyError on any violation.
 */
export function buildPrompt(
  request: { instructions: string; context: PromptContext; schema: object },
  identity: PromptIdentity,
): ChatMessage[] {
  const context = request.context as Record<string, unknown>;
  for (const key of Object.keys(context)) {
    if (!ALLOWED_TOP_LEVEL.has(key)) {
      throw new PromptPrivacyError(key, "is not an allowed prompt field");
    }
  }

  const needles = [identity.userId, identity.email, identity.displayName]
    .map((v) => v?.trim())
    .filter((v): v is string => !!v);
  const identityPatterns = needles.map(wholeWordPattern);
  for (const [key, value] of Object.entries(context)) checkValue(value, key, identityPatterns);

  const system =
    `${request.instructions.trim()}\n\n` +
    "Use only the facts in the user message. Reply with one JSON object, and nothing else, that matches this " +
    `JSON schema:\n${JSON.stringify(request.schema)}`;

  return [
    { role: "system", content: system },
    { role: "user", content: JSON.stringify(context) },
  ];
}
