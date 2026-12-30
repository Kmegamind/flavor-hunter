// AC-11-105 Where it applies 3 (#412) [safety]: the TypeScript list-item split reads its per-code-point classes
// from a table generated from `flavor_pipeline.unicode_classes` (Unicode 15.0), never from JavaScript's `\p{...}`
// classes, which follow the Node runtime's Unicode version. The full check of every code point and the staleness
// check run in pytest (pipeline/tests/test_lexicon_list_items_412.py, Tests 9); these spot checks pin the
// interface the app uses. Non-ASCII characters are written as code points.
import { describe, expect, it } from "vitest";

import { charClass, isNormGap } from "./unicode-classes.generated";

describe("generated Unicode classes (AC-11-103 SQL = Python (a), (c))", () => {
  it.each([
    [0x2c, "separator"], // ,
    [0x3b, "separator"], // ;
    [0x0a, "separator"], // line break
    [0xa0, "separator"], // no-break space (#418)
    [0x2009, "separator"], // thin space (#418)
    [0xff07, "separator"], // full-width apostrophe (#418)
    [0x0378, "separator"], // unassigned in Unicode 15.0
    [0x20f1, "separator"], // unassigned, inside a combining block
    [0x1c89, "separator"], // unassigned in Unicode 15.0 (a letter in 16.0)
    [0x20, "joiner"],
    [0x09, "joiner"],
    [0x2d, "joiner"],
    [0x2010, "joiner"],
    [0x2011, "joiner"],
    [0x27, "joiner"],
    [0x2018, "joiner"],
    [0x2019, "joiner"],
    [0x26, "joiner"], // `&` is the separator word `and`, not a separator character
    [0x61, "word"],
    [0x39, "word"],
    [0xe9, "word"],
    [0x0303, "word"], // a mark
    [0x6ef7, "word"],
  ] as const)("U+%s is a %s", (cp, want) => {
    expect(charClass(cp)).toBe(want);
  });

  it.each([
    [0x0303, true], // combining tilde
    [0x0378, true], // unassigned
    [0x1c89, true], // unassigned in Unicode 15.0
    [0xff07, true], // full-width apostrophe: the two normalisations differ
    [0x61, false],
    [0x2c, false],
    [0xe9, false],
  ] as const)("norm_gap U+%s is %s", (cp, want) => {
    expect(isNormGap(cp)).toBe(want);
  });
});
