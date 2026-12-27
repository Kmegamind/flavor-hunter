"use client";

import Link from "next/link";
import { createContext, useContext, useId, type ReactNode } from "react";

import { Icon } from "./icons";

/**
 * Grouped list, inset grouped (DESIGN 5.4). A `ListSection` is one rounded `--color-surface` group with an optional
 * header (form style or prominent) and footer; `ListRow`s go inside. Separators are hairlines inset to the row text
 * and stop before the last row. Rows are plain, push (`href`), action (`onClick`) or selection (checkbox / radio,
 * the whole row toggles and shows a trailing checkmark when on).
 */
/** True inside a radiogroup section: its rows are not list items there, so their `<li>` drops the role. */
const InRadioGroup = createContext(false);

export function ListSection({
  header,
  headerStyle = "form",
  headerAction,
  footer,
  selectionGroup,
  children,
}: {
  header?: string;
  /** form = footnote secondary (settings, onboarding); prominent = title-3 label (My Taste, Today, Passport). */
  headerStyle?: "form" | "prominent";
  /** Optional trailing plain button next to a prominent header ("See all"). */
  headerAction?: ReactNode;
  footer?: ReactNode;
  /** "radio" makes the group a radiogroup named by the header (single-select rows). */
  selectionGroup?: "radio";
  children: ReactNode;
}) {
  const headerId = useId();
  return (
    <section className="flex flex-col">
      {header &&
        (headerStyle === "prominent" ? (
          <div className="flex items-end justify-between px-1 pb-2">
            <h2 id={headerId} className="text-title-3 text-label">
              {header}
            </h2>
            {headerAction}
          </div>
        ) : (
          <h2 id={headerId} className="px-4 pb-1.5 text-footnote font-normal text-label-secondary">
            {header}
          </h2>
        ))}
      <ul
        role={selectionGroup === "radio" ? "radiogroup" : undefined}
        aria-labelledby={header ? headerId : undefined}
        className="overflow-hidden rounded-card bg-surface"
      >
        <InRadioGroup.Provider value={selectionGroup === "radio"}>{children}</InRadioGroup.Provider>
      </ul>
      {footer && <p className="px-4 pt-1.5 text-footnote text-label-secondary">{footer}</p>}
    </section>
  );
}

export type ListRowSelection = {
  kind: "checkbox" | "radio";
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
};

export type ListRowTrailing = "chevron" | { value: string } | ReactNode;

export function ListRow({
  title,
  subtitle,
  leading,
  leadingSize = "icon",
  trailing,
  href,
  onClick,
  selection,
  label,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  /** A 20 px icon or a `tile-sm` image tile. */
  leading?: ReactNode;
  leadingSize?: "icon" | "tile";
  /** "chevron" for a push row, `{ value }` for a secondary value, or any node (a small button, a plain button). */
  trailing?: ListRowTrailing;
  href?: string;
  onClick?: () => void;
  selection?: ListRowSelection;
  /** The accessible name of a push or button row when it should differ from its visible title. */
  label?: string;
}) {
  const inRadioGroup = useContext(InRadioGroup);
  const tile = leadingSize === "tile";
  const interactive = !!(href || onClick || selection);
  const content = (
    <>
      {leading && <span className={`flex shrink-0 items-center text-tint ${tile ? "" : "[&_svg]:size-5"}`}>{leading}</span>}
      {/* The text column carries the separator, so it starts at the text (inset past a leading icon or tile). */}
      <span
        className={`flex min-w-0 flex-1 items-center gap-3 self-stretch border-b-(length:--spacing-hairline) border-separator py-3 pr-4 group-last/row:border-b-0 ${
          tile ? "min-h-14" : "min-h-touch"
        }`}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
          <span className="text-body text-label">{title}</span>
          {subtitle && <span className="text-footnote text-label-secondary">{subtitle}</span>}
        </span>
        <Trailing trailing={trailing} selection={selection} />
      </span>
    </>
  );
  const rowClass = `flex w-full items-center gap-3 pl-4 ${interactive ? "active:bg-fill" : ""}`;

  let row: ReactNode;
  if (selection) {
    row = (
      <button
        type="button"
        role={selection.kind}
        aria-checked={selection.checked}
        onClick={() => selection.onCheckedChange(selection.kind === "radio" ? true : !selection.checked)}
        className={rowClass}
      >
        {content}
      </button>
    );
  } else if (href) {
    row = (
      <Link href={href} aria-label={label} className={rowClass}>
        {content}
      </Link>
    );
  } else if (onClick) {
    row = (
      <button type="button" onClick={onClick} aria-label={label} className={rowClass}>
        {content}
      </button>
    );
  } else {
    row = <div className={rowClass}>{content}</div>;
  }
  return <li role={inRadioGroup ? "none" : undefined} className="group/row">{row}</li>;
}

function Trailing({ trailing, selection }: { trailing?: ListRowTrailing; selection?: ListRowSelection }) {
  if (selection) {
    return selection.checked ? (
      <Icon name="checkmark" className="size-5 text-tint" strokeWidth={2.2} />
    ) : (
      <span aria-hidden="true" className="size-5 shrink-0" />
    );
  }
  if (trailing === "chevron") return <Icon name="chevron.right" className="size-3.5 text-label-secondary" strokeWidth={2.4} />;
  if (trailing && typeof trailing === "object" && "value" in trailing && typeof trailing.value === "string") {
    return <span className="shrink-0 text-body text-label-secondary">{trailing.value}</span>;
  }
  return trailing ? <span className="flex shrink-0 items-center">{trailing as ReactNode}</span> : null;
}
