import { Icon } from "./icons";

/**
 * The mark before a place name (DESIGN 5, "Place marks"): the flag from the `places` table, or the neutral `mappin`
 * icon when the table gives the place no flag. It only reads the data. Decorative: the display name always follows
 * in text, so the mark is hidden from screen readers.
 */
export function PlaceMark({ flag, className = "" }: { flag: string | null; className?: string }) {
  return (
    <span aria-hidden="true" className={`inline-flex items-center ${className}`}>
      {flag ? flag : <Icon name="mappin" />}
    </span>
  );
}
