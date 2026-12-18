"use client";

import { useActionState, useState } from "react";

import { type EmailLinkState, sendEmailLink } from "../actions";
import { normalizeEmail } from "./email-address";

const INVALID = "Enter a valid email address.";
const SEND_FAILED = "We couldn't send the link. Try again.";

/** Email field, inline error and "Send link"; then the sent state (AC-09-02). */
export function EmailSignInForm() {
  const [state, formAction, pending] = useActionState<EmailLinkState, FormData>(sendEmailLink, {
    status: "idle",
  });
  const [clientInvalid, setClientInvalid] = useState(false);
  // Bumped by "Use a different email" so the form shows again after a sent state.
  const [attempt, setAttempt] = useState(0);
  const [shownFor, setShownFor] = useState<EmailLinkState | null>(null);

  if (state.status === "sent" && shownFor !== state) {
    return (
      <section role="status" className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
        {/* Envelope line icon (SF Symbols "envelope" style; the icon set arrives with the UI kit). */}
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
          className="size-12 text-label-secondary"
        >
          <rect x="3" y="5.5" width="18" height="13" rx="2" />
          <path d="m3.5 7 8.5 6.5L20.5 7" />
        </svg>
        <p className="text-headline text-label">Check your inbox for a sign-in link.</p>
        <button
          type="button"
          className="h-touch text-body text-tint"
          onClick={() => {
            setShownFor(state);
            setAttempt((n) => n + 1);
          }}
        >
          Use a different email
        </button>
      </section>
    );
  }

  const serverError =
    shownFor === state ? null : state.status === "invalid" ? INVALID : state.status === "error" ? SEND_FAILED : null;
  const error = clientInvalid ? INVALID : serverError;
  const defaultEmail = state.status !== "idle" && state.status !== "sent" ? state.email : "";

  return (
    <form
      key={attempt}
      noValidate
      action={formAction}
      onSubmit={(e) => {
        const value = new FormData(e.currentTarget).get("email");
        const invalid = normalizeEmail(String(value ?? "")) === null;
        setClientInvalid(invalid);
        if (invalid) e.preventDefault();
      }}
      className="flex flex-1 flex-col"
    >
      <div className="rounded-control bg-surface px-4">
        <label htmlFor="email" className="sr-only">
          Email
        </label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          placeholder="Email"
          defaultValue={defaultEmail}
          aria-invalid={error === INVALID}
          aria-describedby={error ? "email-error" : undefined}
          onChange={() => setClientInvalid(false)}
          className="h-touch w-full bg-transparent text-body text-label outline-none"
        />
      </div>
      {error && (
        <p id="email-error" role="alert" className="px-4 pt-2 text-footnote text-destructive">
          {error}
        </p>
      )}
      <div className="mt-auto pb-4 pt-4">
        <button
          type="submit"
          disabled={pending}
          className="h-button w-full rounded-capsule bg-tint px-5 text-headline text-on-tint disabled:opacity-50"
        >
          {pending ? "Sending…" : "Send link"}
        </button>
      </div>
    </form>
  );
}
