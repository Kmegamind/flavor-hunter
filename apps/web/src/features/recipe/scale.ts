/**
 * Servings rescale quantities in the browser, without an AI call (issue 101, AC-08-18). The recipe gives every
 * quantity for the servings it was written for, in metric and US units; the screen multiplies by chosen / written and
 * rounds to what a kitchen shows: whole grams above 10, 5 g steps above 100, kg and l from 1000, and quarter or third
 * fractions for US units and counts.
 */

export type Quantity = { amount: number | null; unit: string; usAmount: number | null; usUnit: string };

export function scaleAmount(amount: number | null, from: number, to: number): number | null {
  if (amount === null || from <= 0) return amount;
  return (amount * to) / from;
}

function trim(n: number): string {
  return String(Number(n.toFixed(1)));
}

export function formatMetric(amount: number, unit: string): string {
  const u = unit.trim();
  if ((u === "g" || u === "ml") && amount >= 1000) return `${trim(amount / 1000)} ${u === "g" ? "kg" : "l"}`;
  let text: string;
  if (amount < 10) text = trim(amount);
  else if (amount < 100) text = String(Math.round(amount));
  else text = String(Math.round(amount / 5) * 5);
  return u ? `${text} ${u}` : text;
}

const FRACTIONS: readonly [number, string][] = [
  [0, ""],
  [1 / 4, "¼"],
  [1 / 3, "⅓"],
  [1 / 2, "½"],
  [2 / 3, "⅔"],
  [3 / 4, "¾"],
  [1, ""],
];

/** A US quantity or a count with kitchen fractions: "2 ¾ tbsp", "½". */
export function formatUs(amount: number, unit: string): string {
  if (amount < 0.125) return "a pinch";
  let whole = Math.floor(amount);
  const rest = amount - whole;
  let best = FRACTIONS[0];
  for (const f of FRACTIONS) if (Math.abs(f[0] - rest) < Math.abs(best[0] - rest)) best = f;
  if (best[0] === 1) whole += 1;
  const number = [whole > 0 ? String(whole) : "", best[1]].filter(Boolean).join(" ");
  const u = unit.trim();
  return u ? `${number} ${u}` : number;
}

/** "200 g · 7 oz" for `servings` people; one number for a count; "to taste" without an amount. */
export function quantityText(q: Quantity, written: number, servings: number): string {
  const metric = scaleAmount(q.amount, written, servings);
  const us = scaleAmount(q.usAmount, written, servings);
  if (metric === null && us === null) return "to taste";
  if (q.unit.trim() === "" && q.usUnit.trim() === "") return formatUs((metric ?? us)!, "");
  const parts = [metric === null ? null : formatMetric(metric, q.unit), us === null ? null : formatUs(us, q.usUnit)];
  return parts.filter((p): p is string => p !== null).join(" · ");
}
