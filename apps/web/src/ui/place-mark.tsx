import { Icon } from "./icons";

/** Chinese Taipei shows the neutral location icon, never a flag emoji (owner decision 2026-12-17, DESIGN 5). */
const LOCATION_ICON_PLACES: ReadonlySet<string> = new Set(["TW"]);

/**
 * The mark before a place name (DESIGN 5, "Place marks"): the place's flag emoji, or the neutral `mappin` icon for
 * Chinese Taipei and for a place without a flag. Decorative: the display name always follows in text, so the mark is
 * hidden from screen readers. This is the one place the rule lives; screens never render `flag` themselves.
 */
export function PlaceMark({ iso2, flag, className = "" }: { iso2: string; flag: string | null; className?: string }) {
  const useIcon = LOCATION_ICON_PLACES.has(iso2) || !flag;
  return (
    <span aria-hidden="true" className={`inline-flex items-center ${className}`}>
      {useIcon ? <Icon name="mappin" /> : flag}
    </span>
  );
}
