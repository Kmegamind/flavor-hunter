// CSV for the evaluation harness (analysis/model_eval/evaluate.py, #94), which reads the files with pandas.read_csv.
import type { ParticipantRow, RatingRow } from "./score";
import type { ScoreRow } from "./types";

type Cell = string | number | boolean;

function cell(v: Cell): string {
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error(`csv: refusing to write a non-finite number (${v})`);
    return String(v);
  }
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function toCsv<T extends { readonly [K in keyof T]: Cell }>(rows: readonly T[], columns: readonly (keyof T & string)[]): string {
  const lines = [columns.join(",")];
  for (const row of rows) lines.push(columns.map((c) => cell(row[c])).join(","));
  return `${lines.join("\n")}\n`;
}

export function scoresCsv(rows: readonly ScoreRow[]): string {
  return toCsv(
    rows.map((r) => ({ study_id: r.studyId, dish_id: r.dishId, ranker: r.ranker, score: r.score })),
    ["study_id", "dish_id", "ranker", "score"],
  );
}

/** The harness uses `group` only when the column exists, so it is left out when no group was assigned. */
export function participantsCsv(rows: readonly ParticipantRow[]): string {
  const withGroup = rows.some((r) => r.group !== "");
  return toCsv(rows, withGroup ? ["study_id", "consent_order", "status", "group"] : ["study_id", "consent_order", "status"]);
}

export function ratingsCsv(rows: readonly RatingRow[]): string {
  return toCsv(rows, ["study_id", "dish_id", "answer", "would_try", "stratum", "eligible"]);
}
