import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CaretRight } from "@phosphor-icons/react/dist/ssr/CaretRight";
import { Check } from "@phosphor-icons/react/dist/ssr/Check";
import { ForkKnife } from "@phosphor-icons/react/dist/ssr/ForkKnife";
import { Pepper } from "@phosphor-icons/react/dist/ssr/Pepper";
import { MagnifyingGlass } from "@phosphor-icons/react/dist/ssr/MagnifyingGlass";
import { MapPin } from "@phosphor-icons/react/dist/ssr/MapPin";
import { Plus } from "@phosphor-icons/react/dist/ssr/Plus";
import { Sparkle } from "@phosphor-icons/react/dist/ssr/Sparkle";
import { Tray } from "@phosphor-icons/react/dist/ssr/Tray";
import { Warning } from "@phosphor-icons/react/dist/ssr/Warning";
import { X } from "@phosphor-icons/react/dist/ssr/X";
import { Heart } from "@phosphor-icons/react/dist/ssr/Heart";
import { Star } from "@phosphor-icons/react/dist/ssr/Star";
import { ThumbsDown } from "@phosphor-icons/react/dist/ssr/ThumbsDown";
import { Minus } from "@phosphor-icons/react/dist/ssr/Minus";

import { Icon, type ExtraIconName, type IconName } from "./icons";

/** The drawing (the shapes inside the svg) of a rendered icon, without the svg element's own attributes. */
function shapes(markup: string): string {
  return markup.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");
}

const PHOSPHOR: Record<IconName | ExtraIconName, typeof Check> = {
  "chevron.right": CaretRight,
  checkmark: Check,
  "exclamationmark.triangle": Warning,
  "fork.knife": ForkKnife,
  tray: Tray,
  plus: Plus,
  sparkles: Sparkle,
  pepper: Pepper,
  magnifyingglass: MagnifyingGlass,
  mappin: MapPin,
  xmark: X,
  // The How was it? answers (issue #285, DESIGN 6.7): Crave (star), Would order (heart), Wouldn't order (hand.thumbsdown).
  star: Star,
  heart: Heart,
  "hand.thumbsdown": ThumbsDown,
  // The Swipe No impression button (issue #248, DESIGN 5.8).
  minus: Minus,
};

describe("UI kit icons (DESIGN 5.15, Phosphor)", () => {
  it.each(Object.entries(PHOSPHOR) as [IconName | ExtraIconName, typeof Check][])(
    "%s draws its Phosphor icon in the regular weight",
    (name, Phosphor) => {
      const ours = renderToStaticMarkup(<Icon name={name} />);
      expect(shapes(ours)).toBe(shapes(renderToStaticMarkup(<Phosphor weight="regular" />)));
    },
  );

  it("takes the text colour, is 1em by default and is decorative", () => {
    const svg = renderToStaticMarkup(<Icon name="plus" />);
    expect(svg).toContain('fill="currentColor"');
    expect(svg).toContain('width="1em"');
    expect(svg).toContain('height="1em"');
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).toContain('focusable="false"');
  });

  it("keeps a caller's size class", () => {
    expect(renderToStaticMarkup(<Icon name="tray" className="size-12" />)).toContain('class="shrink-0 size-12"');
  });

  it("maps a heavier stroke to the bold weight and a lighter one to the light weight", () => {
    expect(shapes(renderToStaticMarkup(<Icon name="checkmark" strokeWidth={2.2} />))).toBe(
      shapes(renderToStaticMarkup(<Check weight="bold" />)),
    );
    expect(shapes(renderToStaticMarkup(<Icon name="tray" strokeWidth={1.4} />))).toBe(
      shapes(renderToStaticMarkup(<Tray weight="light" />)),
    );
  });
});
