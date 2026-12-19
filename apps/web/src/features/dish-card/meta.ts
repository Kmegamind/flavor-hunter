// The dish card's meta line (DESIGN 5.7 item 4; docs/features/02-today.md AC-02-15, AC-02-16). Pure.
//
// Cook at home: "35 min · Easy" when the practicality fields are labelled, else "{n} key ingredients · {effort}".
// Eat out: "Easy to find" / "Findable" / "Harder to find" from the dish-level US availability field, and no line at
// all when that field is empty. No distance, price or open status: the restaurant layer is out of scope (Q4).
//
// HEURISTIC thresholds (owner may tune; listed in the PR notes): difficulty 0-1 is Easy, 2 Some effort, 3 A project;
// without a difficulty, up to 5 key ingredients is Easy, 6-9 Some effort, 10 or more A project; availability 4-5 is
// Easy to find, 3 Findable, 1-2 Harder to find.
import type { Segment } from "../../engine/today/rank-today";
import type { Dish, FlavourGrammar } from "../../engine/types";

/** The dish fields the meta line reads. */
export type MetaInput = Pick<Dish, "makeTimeMin" | "homeMakeDifficulty" | "eatOutUs" | "flavourGrammar">;

/** The leading icon (DESIGN 5.7: clock, basket, fork) and the words. */
export interface MetaLine {
  readonly icon: "clock" | "basket" | "fork";
  readonly text: string;
}

export type Effort = "Easy" | "Some effort" | "A project";

const SEP = " · ";

function effortFromDifficulty(d: 0 | 1 | 2 | 3): Effort {
  if (d <= 1) return "Easy";
  return d === 2 ? "Some effort" : "A project";
}

function effortFromCount(n: number): Effort {
  if (n <= 5) return "Easy";
  return n <= 9 ? "Some effort" : "A project";
}

/** Base (sauce, broth) and body ingredients that cannot be left out. Accents are finishes, not key ingredients. */
export function keyIngredientCount(grammar: FlavourGrammar): number {
  return [...grammar.base, ...grammar.body].filter((i) => !i.optional).length;
}

/** AC-02-15. Null when neither the time nor any key ingredient is known. */
export function cookMeta(dish: MetaInput): MetaLine | null {
  const n = keyIngredientCount(dish.flavourGrammar);
  if (dish.makeTimeMin !== null && dish.homeMakeDifficulty !== null) {
    return { icon: "clock", text: `${dish.makeTimeMin} min${SEP}${effortFromDifficulty(dish.homeMakeDifficulty)}` };
  }
  if (n === 0) return null;
  const effort = dish.homeMakeDifficulty !== null ? effortFromDifficulty(dish.homeMakeDifficulty) : effortFromCount(n);
  return { icon: "basket", text: `${n} key ${n === 1 ? "ingredient" : "ingredients"}${SEP}${effort}` };
}

/** AC-02-16. Null (the line is omitted) when the US availability field is empty. */
export function eatOutMeta(dish: MetaInput): MetaLine | null {
  const a = dish.eatOutUs;
  if (a === null) return null;
  const text = a >= 4 ? "Easy to find" : a === 3 ? "Findable" : "Harder to find";
  return { icon: "fork", text };
}

/** The meta line for a card in the given Today segment. */
export function metaLine(segment: Segment, dish: MetaInput): MetaLine | null {
  return segment === "cook" ? cookMeta(dish) : eatOutMeta(dish);
}
