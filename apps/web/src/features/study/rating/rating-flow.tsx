"use client";

import { useState } from "react";

import { Button, ContentUnavailable, PlaceMark } from "../../../ui";

/**
 * The rating study's rating step (issue #78, feature 11, AC-11-32). One dish at a time, with the shared English name,
 * the variant and the place as the `places` table names it (AC-06-12). The rater taps "Loved it / It was fine /
 * Not for me" if they have eaten it, or "Haven't had it" and then "Would you try it? Yes / Maybe / No". Every tap is
 * saved on the server before the next dish shows; the server decides which dish is next, so a reload resumes at the
 * same place (src/server/study/rating.ts). Progress reads "{n} of {total}".
 */

export interface RatingFlowDish {
  readonly dishId: string;
  readonly name: string;
  readonly variantLabel: string | null;
  readonly place: { readonly iso2: string; readonly displayName: string; readonly flag: string | null } | null;
}

/** The server's RatingState (src/server/study/rating.ts) without the onboarding case. */
export type RatingFlowState =
  | {
      readonly status: "rating";
      readonly position: number;
      readonly total: number;
      readonly dish: RatingFlowDish;
      readonly haveNotHad: boolean;
    }
  | { readonly status: "done"; readonly total: number };

export type RatingAnswer =
  | { dishId: string; eaten: true; rating: "loved" | "fine" | "not_for_me" }
  | { dishId: string; eaten: false; wouldTry: "yes" | "maybe" | "no" | null };

export type SaveRating = (answer: RatingAnswer) => Promise<{ ok: true; state: RatingFlowState } | { ok: false }>;

export const SAVE_FAILED = "We couldn't save your answer. Try again.";

const EATEN = [
  { label: "Loved it", rating: "loved" },
  { label: "It was fine", rating: "fine" },
  { label: "Not for me", rating: "not_for_me" },
] as const;

const WOULD_TRY = [
  { label: "Yes", wouldTry: "yes" },
  { label: "Maybe", wouldTry: "maybe" },
  { label: "No", wouldTry: "no" },
] as const;

export function RatingFlow({ initial, save }: { initial: RatingFlowState; save: SaveRating }) {
  const [state, setState] = useState<RatingFlowState>(initial);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  async function answer(a: RatingAnswer) {
    setSaving(true);
    setFailed(false);
    try {
      const result = await save(a);
      if (result.ok) setState(result.state);
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  if (state.status === "done") {
    return (
      <div className="flex flex-1 flex-col justify-center">
        <ContentUnavailable
          icon="checkmark"
          title="Thank you!"
          message={
            state.total > 0
              ? "That's every dish. Your answers are saved, and you can close this page."
              : "We have no dishes to ask you about under your food rules yet. Thank you for joining."
          }
        />
      </div>
    );
  }

  const { dish, position, total, haveNotHad } = state;
  const percent = (position / total) * 100;

  return (
    <div className="flex flex-1 flex-col gap-6 pt-4 pb-4">
      <header className="flex flex-col gap-2">
        <p className="text-subheadline text-label-secondary">{`${position} of ${total}`}</p>
        <div
          role="progressbar"
          aria-label={`Dish ${position} of ${total}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="h-track w-full overflow-hidden rounded-capsule bg-fill"
        >
          <div
            className="h-full rounded-capsule bg-label transition-[width] duration-(--duration-fast)"
            style={{ width: `${percent}%` }}
          />
        </div>
      </header>

      <article key={dish.dishId} className="flex flex-col gap-2 rounded-card bg-surface p-4">
        <h1 className="text-title-1 text-label">{dish.name}</h1>
        {dish.variantLabel && <p className="text-body text-label-secondary">{dish.variantLabel}</p>}
        {dish.place && (
          <p className="flex items-center gap-1.5 text-subheadline text-label-secondary">
            <PlaceMark flag={dish.place.flag} />
            <span>{dish.place.displayName}</span>
          </p>
        )}
      </article>

      <section className="mt-auto flex flex-col gap-2" aria-live="polite">
        <h2 className="text-headline text-label">{haveNotHad ? "Would you try it?" : "Have you had it?"}</h2>
        {failed && (
          <p role="alert" className="text-footnote text-destructive">
            {SAVE_FAILED}
          </p>
        )}
        {haveNotHad
          ? WOULD_TRY.map(({ label, wouldTry }) => (
              <Button
                key={wouldTry}
                variant="bordered"
                block
                disabled={saving}
                onClick={() => answer({ dishId: dish.dishId, eaten: false, wouldTry })}
              >
                {label}
              </Button>
            ))
          : EATEN.map(({ label, rating }) => (
              <Button
                key={rating}
                variant="bordered"
                block
                disabled={saving}
                onClick={() => answer({ dishId: dish.dishId, eaten: true, rating })}
              >
                {label}
              </Button>
            ))}
        {!haveNotHad && (
          <Button
            variant="plain"
            disabled={saving}
            onClick={() => answer({ dishId: dish.dishId, eaten: false, wouldTry: null })}
          >
            Haven&apos;t had it
          </Button>
        )}
      </section>
    </div>
  );
}
