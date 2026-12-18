import "server-only";

import packageJson from "../../../package.json";

/**
 * Product events (issue #31): one row in `public.app_events` per event, with the envelope from
 * docs/features/README.md. Feature code calls logEvent() on the server with the signed-in user's id, the
 * event_name and props from its feature PRD, and (when the browser sent one) the client timestamp.
 *
 * Props never carry anything that could identify a person: no email, no name (of a person or a dish; dishes are
 * `dish_id`), no free text. logEvent refuses such props before anything is written.
 */

/** A new session starts when the user's previous event is this old or older. */
export const SESSION_IDLE_MS = 30 * 60 * 1000;

/** Longest string a prop value may be: ids, codes and enum values fit; sentences do not. */
export const MAX_PROP_STRING_LENGTH = 64;

/** One row of public.app_events, as written. */
export type AppEventRow = {
  event_id: string;
  user_id: string;
  event_name: string;
  props: Record<string, unknown>;
  /** When the browser says it happened (ISO 8601), or null for server-side events. */
  client_ts: string | null;
  /** When the server logged it (ISO 8601). */
  server_ts: string;
  session_id: string;
  app_version: string;
  /** engine_config version behind the picks this event is about, or null when no engine is involved. */
  engine_version: string | null;
};

/** The fields of a user's most recent event that decide the session. */
export type LastEvent = { session_id: string; server_ts: string };

/** Where events are read from and written to (Supabase in the app, an in-memory fake in unit tests). */
export interface EventStore {
  lastEvent(userId: string): Promise<LastEvent | null>;
  insert(row: AppEventRow): Promise<void>;
}

export type LogEventInput = {
  userId: string;
  eventName: string;
  props?: Record<string, unknown>;
  clientTs?: string | Date | null;
  engineVersion?: string | null;
};

export type LogEventDeps = {
  now?: () => Date;
  newId?: () => string;
  appVersion?: string;
};

/** Props that could identify a person, or that are not plain JSON objects. */
export class EventPropsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EventPropsError";
  }
}

const EVENT_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const EMAIL_LIKE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
/** Keys naming a person or a dish, or the user id (the envelope carries it). `has_name` is a flag and allowed. */
const FORBIDDEN_KEYS = new Set([
  "name",
  "username",
  "user_name",
  "display_name",
  "full_name",
  "first_name",
  "last_name",
  "dish_name",
  "user_id",
  "phone",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkProps(value: unknown, path: string): void {
  if (Array.isArray(value)) {
    value.forEach((item, i) => checkProps(item, `${path}[${i}]`));
    return;
  }
  if (isPlainObject(value)) {
    for (const [key, inner] of Object.entries(value)) {
      const k = key.toLowerCase();
      if (FORBIDDEN_KEYS.has(k) || k.includes("email")) {
        throw new EventPropsError(`event props may not contain "${path}${key}"`);
      }
      checkProps(inner, `${path}${key}.`);
    }
    return;
  }
  if (typeof value === "string") {
    const where = path.replace(/\.$/, "") || "props";
    if (EMAIL_LIKE.test(value)) throw new EventPropsError(`${where} looks like an email address`);
    if (value.length > MAX_PROP_STRING_LENGTH) {
      throw new EventPropsError(`${where} is longer than ${MAX_PROP_STRING_LENGTH} characters (free text?)`);
    }
    return;
  }
  if (value === null || typeof value === "number" || typeof value === "boolean") return;
  throw new EventPropsError(`${path || "props"} holds a ${typeof value}, which is not JSON`);
}

function toIso(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`client timestamp ${String(value)} is not a date`);
  return date.toISOString();
}

/**
 * Builds the event envelope, checks it, works out the session and writes the row. Returns the row written.
 * Throws EventPropsError for props that could identify a person, and Error for a bad event name or timestamp.
 */
export async function logEvent(
  store: EventStore,
  input: LogEventInput,
  deps: LogEventDeps = {},
): Promise<AppEventRow> {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? (() => crypto.randomUUID());

  if (!EVENT_NAME.test(input.eventName)) {
    throw new Error(`event name "${input.eventName}" must be snake_case, 1–64 characters`);
  }
  const props = input.props ?? {};
  if (!isPlainObject(props)) throw new EventPropsError("event props must be a JSON object");
  checkProps(props, "");
  const clientTs = input.clientTs == null ? null : toIso(input.clientTs);

  const serverTime = now();
  const eventId = newId();
  const last = await store.lastEvent(input.userId);
  const idleMs = last ? serverTime.getTime() - new Date(last.server_ts).getTime() : Infinity;
  const sessionId = last && idleMs < SESSION_IDLE_MS ? last.session_id : newId();

  const row: AppEventRow = {
    event_id: eventId,
    user_id: input.userId,
    event_name: input.eventName,
    props,
    client_ts: clientTs,
    server_ts: serverTime.toISOString(),
    session_id: sessionId,
    app_version: deps.appVersion ?? packageJson.version,
    engine_version: input.engineVersion ?? null,
  };
  await store.insert(row);
  return row;
}
