"use client";

import type { ButtonHTMLAttributes, MouseEvent } from "react";

/**
 * Buttons (DESIGN 5.2). Prominent = primary (one per view), Bordered = secondary, Bordered small = action chip size,
 * Plain = text button, Destructive = plain in `--color-destructive`, Circle = icon-only (pass `aria-label`).
 * Pressed: opacity 0.7. Disabled: `--color-fill` background, secondary text, `aria-disabled` (stays focusable and
 * announced; clicks are ignored). Every variant has a 44 × 44 hit area.
 */
export type ButtonVariant = "prominent" | "bordered" | "bordered-small" | "plain" | "destructive" | "circle";

const BASE =
  "relative inline-flex shrink-0 items-center justify-center gap-2 select-none transition-opacity duration-(--duration-fast) active:opacity-70 aria-disabled:cursor-not-allowed aria-disabled:active:opacity-100";

/** A small visible shape gets a 44 px hit area from an invisible ::before that is at least `--spacing-touch` tall. */
const HIT_AREA =
  "before:absolute before:top-1/2 before:left-1/2 before:h-touch before:w-[max(100%,var(--spacing-touch))] before:-translate-1/2 before:content-['']";

const FILLED_DISABLED = "aria-disabled:bg-fill aria-disabled:text-label-secondary";

const VARIANTS: Record<ButtonVariant, string> = {
  prominent: `h-button rounded-capsule bg-tint px-5 text-headline text-on-tint ${FILLED_DISABLED}`,
  bordered: `h-button rounded-capsule bg-tint-soft px-5 text-headline text-tint ${FILLED_DISABLED}`,
  "bordered-small": `h-control rounded-capsule bg-tint-soft px-3 text-subheadline font-semibold text-tint ${HIT_AREA} ${FILLED_DISABLED}`,
  plain: "min-h-touch min-w-touch px-1 text-body text-tint aria-disabled:text-label-secondary",
  destructive: "min-h-touch min-w-touch px-1 text-body text-destructive aria-disabled:text-label-secondary",
  circle: `size-button rounded-capsule bg-tint-soft text-tint [&_svg]:size-5 ${FILLED_DISABLED}`,
};

/** The classes of a variant, for a `<Link>` or `<a>` that must look like a button. */
export function buttonClasses(variant: ButtonVariant = "prominent", extra = ""): string {
  return `${BASE} ${VARIANTS[variant]} ${extra}`.trim();
}

export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "disabled"> & {
  variant?: ButtonVariant;
  /** Shown as `aria-disabled`: the button keeps focus and its name, and clicks do nothing. */
  disabled?: boolean;
  /** Full width of the container (large buttons in bars and sheets). */
  block?: boolean;
};

export function Button({ variant = "prominent", disabled = false, block = false, className = "", type = "button", onClick, ...rest }: ButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      aria-disabled={disabled || undefined}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        if (disabled) {
          event.preventDefault();
          return;
        }
        onClick?.(event);
      }}
      className={buttonClasses(variant, `${block ? "w-full" : ""} ${className}`)}
    />
  );
}
