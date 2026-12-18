import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Cards } from "@phosphor-icons/react/dist/ssr/Cards";
import { ForkKnife } from "@phosphor-icons/react/dist/ssr/ForkKnife";
import { UserCircle } from "@phosphor-icons/react/dist/ssr/UserCircle";

import { TabIcon } from "./tab-icons";
import type { TabId } from "./tabs";

/** The drawing (the shapes inside the svg) of a rendered icon, without the svg element's own attributes. */
function shapes(markup: string): string {
  return markup.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");
}

const EXPECTED: [TabId, typeof Cards][] = [
  ["today", ForkKnife],
  ["swipe", Cards],
  ["my-taste", UserCircle],
];

describe("tab bar icons (DESIGN 5.15, Phosphor)", () => {
  it.each(EXPECTED)("%s is filled when selected", (id, Phosphor) => {
    const svg = renderToStaticMarkup(<TabIcon id={id} filled className="size-icon" />);
    expect(svg).toContain('data-weight="fill"');
    expect(shapes(svg)).toBe(shapes(renderToStaticMarkup(<Phosphor weight="fill" />)));
  });

  it.each(EXPECTED)("%s is outline (regular weight) when not selected", (id, Phosphor) => {
    const svg = renderToStaticMarkup(<TabIcon id={id} filled={false} className="size-icon" />);
    expect(svg).toContain('data-weight="regular"');
    expect(shapes(svg)).toBe(shapes(renderToStaticMarkup(<Phosphor weight="regular" />)));
  });

  it("the filled and outline drawings differ", () => {
    const on = shapes(renderToStaticMarkup(<TabIcon id="swipe" filled />));
    const off = shapes(renderToStaticMarkup(<TabIcon id="swipe" filled={false} />));
    expect(on).not.toBe(off);
  });

  it("is decorative, takes the text colour and the caller's size class", () => {
    const svg = renderToStaticMarkup(<TabIcon id="today" filled={false} className="size-icon" />);
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).toContain('focusable="false"');
    expect(svg).toContain('fill="currentColor"');
    expect(svg).toContain('class="size-icon"');
  });
});
