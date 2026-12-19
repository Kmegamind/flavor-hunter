/**
 * The Today day/time line (AC-02-01, DESIGN 6.3): "Friday evening", in the device's local time, without a name and
 * without a clock. HEURISTIC part boundaries (owner may tune): morning 5:00-11:59, afternoon 12:00-16:59, evening
 * 17:00-20:59, night 21:00-4:59; the small hours belong to the night before ("Friday night" at 1:30 on Saturday).
 */
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

function partOfDay(hour: number): string {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "afternoon";
  if (hour >= 17 && hour < 21) return "evening";
  return "night";
}

export function dayTimeLine(now: Date): string {
  const hour = now.getHours();
  const day = hour < 5 ? (now.getDay() + 6) % 7 : now.getDay();
  return `${WEEKDAYS[day]} ${partOfDay(hour)}`;
}
