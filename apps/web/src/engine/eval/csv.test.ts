// #99: the CSV files the harness in analysis/model_eval/evaluate.py reads (pandas.read_csv).
import { describe, expect, it } from "vitest";

import { participantsCsv, ratingsCsv, scoresCsv, toCsv } from "./csv";

describe("toCsv", () => {
  it("writes a header and one line per row, quoting only when needed", () => {
    expect(toCsv([{ a: "x", b: 1 }, { a: 'he said "hi", twice', b: 0.5 }], ["a", "b"])).toBe(
      'a,b\nx,1\n"he said ""hi"", twice",0.5\n',
    );
  });

  it("writes booleans as pandas reads them and keeps full number precision", () => {
    expect(toCsv([{ ok: true, s: 1 / 3 }], ["ok", "s"])).toBe(`ok,s\nTrue,${String(1 / 3)}\n`);
  });

  it("refuses a non-finite score instead of writing NaN", () => {
    expect(() => toCsv([{ s: Number.NaN }], ["s"])).toThrow();
  });
});

describe("harness files", () => {
  it("scores: study_id, dish_id, ranker, score", () => {
    expect(scoresCsv([{ studyId: "u1", dishId: "A/ref", ranker: "full", score: 0.25 }])).toBe(
      "study_id,dish_id,ranker,score\nu1,A/ref,full,0.25\n",
    );
  });

  it("participants: the group column only when the rating tool assigned groups", () => {
    const row = { study_id: "u1", consent_order: 1, status: "completed" as const, group: "" as const };
    expect(participantsCsv([row])).toBe("study_id,consent_order,status\nu1,1,completed\n");
    expect(participantsCsv([{ ...row, group: "eval" }])).toBe("study_id,consent_order,status,group\nu1,1,completed,eval\n");
  });

  it("ratings: answer, would_try, stratum and the eligibility flag", () => {
    expect(
      ratingsCsv([
        { study_id: "u1", dish_id: "A/ref", answer: "not_eaten", would_try: "yes", stratum: "widely_known", eligible: true },
      ]),
    ).toBe("study_id,dish_id,answer,would_try,stratum,eligible\nu1,A/ref,not_eaten,yes,widely_known,True\n");
  });
});
