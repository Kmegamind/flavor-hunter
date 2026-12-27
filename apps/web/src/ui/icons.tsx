import type { IconWeight } from "@phosphor-icons/react";
import { CaretRight } from "@phosphor-icons/react/dist/ssr/CaretRight";
import { Check } from "@phosphor-icons/react/dist/ssr/Check";
import { ForkKnife } from "@phosphor-icons/react/dist/ssr/ForkKnife";
import { Heart } from "@phosphor-icons/react/dist/ssr/Heart";
import { Pepper } from "@phosphor-icons/react/dist/ssr/Pepper";
import { MagnifyingGlass } from "@phosphor-icons/react/dist/ssr/MagnifyingGlass";
import { MapPin } from "@phosphor-icons/react/dist/ssr/MapPin";
import { Minus } from "@phosphor-icons/react/dist/ssr/Minus";
import { Plus } from "@phosphor-icons/react/dist/ssr/Plus";
import { Sparkle } from "@phosphor-icons/react/dist/ssr/Sparkle";
import { Star } from "@phosphor-icons/react/dist/ssr/Star";
import { ThumbsDown } from "@phosphor-icons/react/dist/ssr/ThumbsDown";
import { Tray } from "@phosphor-icons/react/dist/ssr/Tray";
import { Warning } from "@phosphor-icons/react/dist/ssr/Warning";
import { X } from "@phosphor-icons/react/dist/ssr/X";

/**
 * UI kit icons (DESIGN 5.15) from Phosphor (owner decision 2026-12-18, issue 171). Callers use SF Symbols-style names;
 * each maps to one Phosphor icon. Icons come from the package's SSR entry, one file per icon, so they render in
 * Server and Client Components alike (no React context), need no icon font or runtime fetch, and only the icons
 * listed here reach the bundle. They take the text colour (currentColor) and are `1em` unless the caller passes a
 * size class.
 */
export type IconName =
  | "chevron.right"
  | "checkmark"
  | "exclamationmark.triangle"
  | "fork.knife"
  | "tray"
  | "plus"
  | "sparkles"
  | "pepper"
  | "magnifyingglass"
  | "mappin"
  | "xmark"
  | "star"
  | "heart"
  | "hand.thumbsdown";

const ICONS: Record<IconName, typeof Check> = {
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
  // The How was it? answers (DESIGN 6.7): Crave, Would order, Wouldn't order.
  star: Star,
  heart: Heart,
  "hand.thumbsdown": ThumbsDown,
};

/**
 * Icons outside the kit list above: the Swipe No impression button's minus (issue 248, DESIGN 5.8). Kept apart so
 * the kit's IconName (and its test table in icons.test.tsx) stays as it is until that table lists it.
 */
export type ExtraIconName = "minus";

const EXTRA_ICONS: Record<ExtraIconName, typeof Check> = { minus: Minus };

/**
 * Phosphor draws strokes by weight, not by width. On a 24-unit grid its light weight is about 1.1 units, regular
 * 1.5 and bold 2.25, so a caller's stroke width picks the nearest weight; the default (1.8) is regular.
 */
function weightFor(strokeWidth: number): IconWeight {
  if (strokeWidth < 1.5) return "light";
  if (strokeWidth > 2) return "bold";
  return "regular";
}

export function Icon({
  name,
  className = "",
  strokeWidth = 1.8,
  filled = false,
}: {
  name: IconName | ExtraIconName;
  className?: string;
  strokeWidth?: number;
  /** The solid glyph (the pressed Crave star, DESIGN 5.8; the lit My Taste star, 6.8 and 6.9); otherwise the outline. */
  filled?: boolean;
}) {
  const Phosphor = name === "minus" ? EXTRA_ICONS[name] : ICONS[name];
  return (
    <Phosphor
      // 1em by default (the adjacent text size); a size class from the caller wins over these attributes.
      size="1em"
      color="currentColor"
      weight={filled ? "fill" : weightFor(strokeWidth)}
      aria-hidden="true"
      focusable="false"
      className={`shrink-0 ${className}`.trim()}
    />
  );
}
