"use client";

import { useId, useState, type KeyboardEvent, type ReactNode } from "react";

import { Icon } from "../../ui";

import { parseSkipTerm } from "./rules";

/** Shown under the field when the typed text cannot be a skip ingredient. */
export const SKIP_TERM_ERROR = "Use letters, like cilantro or blue cheese.";

/**
 * The "Skip ingredients" token field (AC-01-17, DESIGN 5.5 and 6.2): typed ingredients become removable tokens on
 * Enter, a comma, or when the field loses focus (so a typed skip is never lost on Continue). Tokens are stored
 * normalised (parseSkipTerm), duplicates once. Each token is an "on" toggle chip (DESIGN 5.6) whose button is named
 * "Remove {term}". Used by onboarding step 3 and My rules.
 */
export function SkipTermsField({
  terms,
  onChange,
  footer,
}: {
  terms: readonly string[];
  onChange: (terms: string[]) => void;
  footer?: ReactNode;
}) {
  const headerId = useId();
  const errorId = useId();
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(false);

  function commit() {
    if (text.trim() === "") {
      setText("");
      setInvalid(false);
      return;
    }
    const term = parseSkipTerm(text);
    if (term === null) {
      setInvalid(true);
      return;
    }
    setText("");
    setInvalid(false);
    if (!terms.includes(term)) onChange([...terms, term]);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter" && event.key !== ",") return;
    event.preventDefault();
    commit();
  }

  return (
    <section className="flex flex-col">
      <h2 id={headerId} className="px-4 pb-1.5 text-footnote font-normal text-label-secondary">
        Skip ingredients
      </h2>
      <div className="rounded-card bg-surface px-4">
        <input
          type="text"
          aria-labelledby={headerId}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? errorId : undefined}
          placeholder="Add an ingredient, like cilantro"
          autoComplete="off"
          enterKeyHint="done"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setInvalid(false);
          }}
          onKeyDown={onKeyDown}
          onBlur={commit}
          className="h-touch w-full bg-transparent text-body text-label outline-none placeholder:text-label-secondary"
        />
        {terms.length > 0 && (
          <ul className="flex flex-wrap gap-2 border-t-(length:--spacing-hairline) border-separator py-3">
            {terms.map((term) => (
              <li key={term}>
                <button
                  type="button"
                  aria-label={`Remove ${term}`}
                  onClick={() => onChange(terms.filter((t) => t !== term))}
                  className="relative inline-flex h-control items-center gap-1.5 rounded-capsule bg-tint px-3 text-subheadline font-semibold text-on-tint active:opacity-70 before:absolute before:top-1/2 before:left-0 before:h-touch before:w-full before:-translate-y-1/2 before:content-['']"
                >
                  <Icon name="checkmark" className="size-4" strokeWidth={2.2} />
                  {term}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {invalid && (
        <p id={errorId} className="flex items-center gap-1 px-4 pt-1.5 text-footnote text-destructive">
          <Icon name="exclamationmark.triangle" className="size-4" />
          {SKIP_TERM_ERROR}
        </p>
      )}
      {footer && <p className="px-4 pt-1.5 text-footnote text-label-secondary">{footer}</p>}
    </section>
  );
}
