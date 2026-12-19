import type { TodayMode } from "../../server/today/sessions";

/**
 * The Cook at home / Eat out segment a user who never chose one starts on (AC-02-09), in the device's local time:
 * Eat out all day on Saturday and Sunday and from 19:00 on weekdays, otherwise Cook at home. Weekdays 16:00-19:00
 * stay Cook at home (docs/features/02-today.md open question 3, default as written there).
 */
export const EAT_OUT_FROM_HOUR = 19;

export function defaultTodayMode(now: Date): TodayMode {
  const day = now.getDay();
  const weekend = day === 0 || day === 6;
  return weekend || now.getHours() >= EAT_OUT_FROM_HOUR ? "eat_out" : "cook";
}
