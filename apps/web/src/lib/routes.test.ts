import { describe, expect, it } from "vitest";

import { MY_RULES_HREF as CARD_MENU_HREF } from "../features/card-menu/today-card-menu";
import { MY_RULES_HREF as SWIPE_HREF } from "../features/swipe/stack/swipe-screen";
import { MY_RULES_HREF as TODAY_HREF } from "../features/today/states/today-states";

import { MY_RULES_HREF } from "./routes";

describe("My rules route", () => {
  it("is the one destination of every \"Review my rules\" and \"My rules\" link (AC-07-16, AC-02-29)", () => {
    expect(MY_RULES_HREF).toBe("/my-taste/rules");
    expect([TODAY_HREF, SWIPE_HREF, CARD_MENU_HREF]).toEqual([MY_RULES_HREF, MY_RULES_HREF, MY_RULES_HREF]);
  });
});
