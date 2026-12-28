"use client";

import { useEffect, useRef, useState } from "react";

import { TASTE_CONSTANTS as K } from "../../../engine/config/taste-constants";
import { Button, ErrorState, Icon } from "../../../ui";

import { SwipeScreen, type SwipeApi } from "../../swipe/stack/swipe-screen";
import type { SwipeDeckCard, SwipeView } from "../../swipe/stack/types";
import type { FavouriteCard } from "../favourites/card";
import { Reveal, type RevealDish } from "../reveal/reveal";
import type { RevealData } from "../reveal/reveal-data";

import {
  SHOWN_STEP_COUNT,
  STEP_COUNT,
  stepInput,
  type FavouriteAnswer,
  type OnboardingAnswers,
  type StepInput,
  type StepNumber,
} from "./answers";
import { STEPS, type StepDefinition } from "./steps";

/** AC-01-22: the one message for any failed save; the answers stay on screen. */
export const SAVE_FAILED = "We couldn't save your answers. Try again.";

/** What the flow asks the server to do (server actions in the app, fakes in tests). */
export interface OnboardingFlowActions {
  /** Save one step's answers; on success, the step to show next. */
  save(input: StepInput, durationMs: number): Promise<{ ok: true; step: StepNumber } | { ok: false; errorCode: string }>;
  /** Back from step `from` (the server remembers the step for resume). */
  back(from: StepNumber): Promise<void>;
  /**
   * After step 4 is saved ("Build my taste"): build the first profile and return the reveal (AC-01-21). A flow with
   * no reveal (the rating study, AC-11-30) returns `{ ok: true }` without one and goes straight to `onFinished`.
   * With a `batch` stack (the onboarding batch, AC-01-24) step 5 shows it first and the reveal opens after its Done
   * (AC-01-25). An `unavailable` stack (it failed to load) shows a failure state with Try again (`loadStack`); no
   * stack, or nothing eligible (`rules_empty`, `out_of_cards`), shows the reveal at once (coordinator defaults
   * 2026-12-27).
   */
  finish(): Promise<{ ok: true; reveal?: RevealData; stack?: SwipeView } | { ok: false }>;
  /** Loads the onboarding stack again after a load error (Try again); may throw. */
  loadStack?(): Promise<SwipeView>;
  /**
   * The reveal's Taste profile tags (AC-01-21, AC-12-19), read once after step 5's Done is applied so the step-5 answers
   * count; its answer replaces the tags of `finish`. Throws when it fails.
   */
  revealTags?(): Promise<readonly string[]>;
  /** The Swipe API the step-5 stack uses (act, undo, done); the app passes `fetchSwipeApi`. */
  swipeApi?: SwipeApi;
  /** The rows for the saved favourites, shown on the reveal (null where a dish is gone). Throws when it fails. */
  cards?(favourites: readonly FavouriteAnswer[]): Promise<(FavouriteCard | null)[]>;
  /** "Show my picks": mark onboarding finished and log onboarding_completed (AC-01-23). */
  complete?(): Promise<{ ok: boolean }>;
  /** Called once onboarding is finished (the app goes to Today). */
  onFinished(): void;
}

/** What the reveal shows once step 5 is done (or skipped when nothing is eligible); `craves` from step 5's Done. */
type AfterBuild = { reveal: RevealData; favourites: FavouriteCard[]; craves?: RevealDish[] };

/** A step-5 card answered Crave, as a reveal row (AC-01-21): its name, place and tile as the card showed them. */
function revealDishOf(card: SwipeDeckCard): RevealDish {
  const place = card.card.place;
  return {
    key: card.dishId,
    name: card.card.name,
    place: place ? { displayName: place.name, flag: place.flag } : null,
    tileHue: card.card.tileHue,
  };
}

/** AC-01-21: the reveal is complete within 2 s of Done; tags that answer later are not added. */
const REVEAL_BUDGET_MS = 2000;

/** Step 4's button while the profile is being built (DESIGN 6.2: no overlay, option A). */
export const BUILDING_LABEL = "Building your taste…";

/**
 * The onboarding shell (issue #54, DESIGN 6.2): no tab bar; a navigation bar with Back from step 2 and a progress bar
 * (Step n of 5, AC-01-01; steps 1-4 fill 20-80 %, step 5 is the card stack); a large title per step; the step's body; a bottom action bar with the primary button.
 * Answers live here across steps, so Back shows them again (AC-01-02); Continue saves the step's own answers on the
 * server before moving on (AC-01-03); a failed save shows the error and keeps everything (AC-01-22).
 */
export function OnboardingFlow({
  initialStep,
  initialAnswers,
  actions,
  steps = STEPS,
  shownSteps = SHOWN_STEP_COUNT,
}: {
  initialStep: StepNumber;
  initialAnswers: OnboardingAnswers;
  actions: OnboardingFlowActions;
  /** The step definitions; the rating study passes its own versions of the same steps (#78). */
  steps?: Readonly<Record<StepNumber, StepDefinition>>;
  /** The total the progress bar shows: 5 in onboarding (step 5 is the stack); the rating study has 4 (AC-11-30). */
  shownSteps?: number;
}) {
  const [step, setStep] = useState<StepNumber>(initialStep);
  const [answers, setAnswers] = useState<OnboardingAnswers>(initialAnswers);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  // A one-line note for the step just reached (step 2 after "Skip for now", AC-01-09); cleared on the next move.
  const [note, setNote] = useState<string | null>(null);
  // Set once "Build my taste" succeeded: the reveal replaces the steps (AC-01-21).
  const [revealed, setRevealed] = useState<AfterBuild | null>(null);
  // Step 5 (AC-01-24): the onboarding batch after "Build my taste"; its applied Done opens the reveal (AC-01-25).
  const [stack, setStack] = useState<{ view: SwipeView; then: AfterBuild } | null>(null);
  // The step-5 stack failed to load: a failure state with Try again, never a silent skip to the reveal.
  const [stackFailed, setStackFailed] = useState<AfterBuild | null>(null);
  const [stackLoading, setStackLoading] = useState(false);
  // When the current step appeared, for onboarding_step_completed.duration_ms.
  const shownAt = useRef(0);
  useEffect(() => {
    shownAt.current = Date.now();
  }, [step]);

  const definition = steps[step];
  const { Body } = definition;
  const canContinue = !saving && (definition.canContinue?.(answers) ?? true);
  const secondary = definition.secondary?.shown(answers) ? definition.secondary : null;

  /** Save this step (primary button, or the step's plain button with the note it leaves on the next step). */
  async function onPrimary(noteForNext: string | null = null) {
    setSaving(true);
    setFailed(false);
    setNote(null);
    try {
      const result = await actions.save(stepInput(step, answers), Date.now() - shownAt.current);
      if (!result.ok) {
        setFailed(true);
        return;
      }
      if (step === STEP_COUNT) {
        // "Build my taste" (AC-01-21): the profile and the favourite rows together, within the 2 s budget. Either
        // failing shows no reveal; every answer is already saved and stays on screen (AC-01-22).
        const [built, cards] = await Promise.all([
          actions.finish(),
          actions.cards ? actions.cards(answers.favourites) : Promise.resolve([]),
        ]);
        if (!built.ok) {
          setFailed(true);
          return;
        }
        if (!built.reveal) {
          actions.onFinished();
          return;
        }
        const then = { reveal: built.reveal, favourites: cards.filter((c): c is FavouriteCard => c !== null) };
        showAfterBuild(built.stack, then);
        return;
      }
      setStep(result.step);
      setNote(noteForNext);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  /**
   * After the build: step 5 with the user's first batch; the failure state on a load error; else the reveal at once. A
   * later batch (`firstBatch` false: the onboarding batch was already applied, e.g. on another device or before leaving
   * on the reveal) is never shown as step 5: the reveal shows (coordinator default 2026-12-27).
   */
  function showAfterBuild(view: SwipeView | undefined, then: AfterBuild) {
    if (view?.kind === "batch" && view.firstBatch !== false) {
      setStackFailed(null);
      setStack({ view, then });
    } else if (view?.kind === "unavailable" && actions.loadStack) {
      setStackFailed(then);
    } else {
      setStackFailed(null);
      setRevealed(then);
    }
  }

  /** Try again on the failure state: load the stack again; a new failure keeps the state. */
  async function retryStack() {
    if (!stackFailed || !actions.loadStack || stackLoading) return;
    setStackLoading(true);
    try {
      showAfterBuild(await actions.loadStack(), stackFailed);
    } catch {
      // Still failed: the failure state stays, and Try again can be tapped again.
    } finally {
      setStackLoading(false);
    }
  }

  /**
   * Step 5's reload (a stale answer, or a replacement or top-up card's text, AC-01-24, AC-01-26, AC-01-28): the stack
   * again through `loadStack`. A load that fails shows the failure state with Try again, except a `quiet` one (a card's
   * text loaded in the background while loaded cards are left), which only answers `unavailable`; a stack that is no
   * longer the first batch, or nothing eligible, opens the reveal. The Swipe screen takes a first batch in place.
   */
  async function reloadStack(options?: { readonly quiet?: boolean }): Promise<SwipeView> {
    const then = stack?.then;
    if (!actions.loadStack || !then) return { kind: "unavailable" };
    let view: SwipeView;
    try {
      view = await actions.loadStack();
    } catch {
      view = { kind: "unavailable" };
    }
    if (view.kind === "unavailable" && options?.quiet) return view;
    if (view.kind !== "batch" || view.firstBatch === false) showAfterBuild(view, then);
    return view;
  }

  /**
   * Step 5's Done is applied (AC-01-21, AC-01-25): the reveal shows at once with the favourites and Crave rows and no
   * tags; the Taste profile tags are read now, so the step-5 answers count, and join it when they arrive within the 2 s
   * budget. A failed or late read leaves no Taste profile section (never the tags read before step 5).
   */
  function showRevealAfterDone(after: AfterBuild) {
    if (!actions.revealTags) {
      setRevealed(after);
      return;
    }
    setRevealed({ ...after, reveal: { ...after.reveal, tags: [] } });
    const started = Date.now();
    actions.revealTags().then(
      (tags) => {
        if (Date.now() - started > REVEAL_BUDGET_MS) return;
        setRevealed((r) => (r ? { ...r, reveal: { ...r.reveal, tags: [...tags] } } : r));
      },
      () => {
        // No tags: the reveal keeps its rows only.
      },
    );
  }

  function onBack() {
    if (step === 1 || saving) return;
    const from = step;
    setFailed(false);
    setNote(null);
    setStep((from - 1) as StepNumber);
    // The answers are already saved; this only moves the resume point. A lost call is harmless.
    actions.back(from).catch(() => {});
  }

  if (revealed) {
    return (
      <Reveal
        reveal={revealed.reveal}
        favourites={revealed.favourites}
        craves={revealed.craves}
        errorMessage={SAVE_FAILED}
        onShowPicks={async () => {
          const done = actions.complete ? await actions.complete() : { ok: true };
          if (done.ok) actions.onFinished();
          return done.ok;
        }}
      />
    );
  }

  if (stackFailed) {
    // The stack did not load: the shared failure state; Try again loads it again (coordinator default 2026-12-27).
    return (
      <div data-no-bottom-bar className="flex flex-1 flex-col">
        <div aria-hidden="true" className="h-navbar" />
        <ErrorState onRetry={() => void retryStack()} retrying={stackLoading} />
      </div>
    );
  }

  if (stack) {
    // Step 5: the Swipe screen as is, its progress bar labelled as the last onboarding step and the only bar on screen
    // (DESIGN 6.2 "Step 5 progress"); Done on the recap opens the reveal, never Picks Refreshed (AC-01-25, AC-03-17).
    // It has no onboarding bottom action bar, so the layout keeps no room for one (data-no-bottom-bar, DESIGN 6.5).
    return (
      <div data-no-bottom-bar className="flex min-h-0 flex-1 flex-col">
        <SwipeScreen
          initial={stack.view}
          api={actions.swipeApi}
          progressLabel={`Step ${SHOWN_STEP_COUNT} of ${SHOWN_STEP_COUNT}`}
          onApplied={(craves) => showRevealAfterDone({ ...stack.then, craves: craves.map(revealDishOf) })}
          // "{n} of 10": a No impression does not count and draws a replacement card (AC-01-24).
          countedTotal={K.ONBOARDING_CARDS}
          reloadView={reloadStack}
        />
      </div>
    );
  }

  const percent = (step / shownSteps) * 100;
  // After a failed save the primary button is the "Try again" of AC-01-22 on step 4; it saves and builds again.
  const primaryLabel =
    step === STEP_COUNT && saving ? BUILDING_LABEL : step === STEP_COUNT && failed ? "Try again" : definition.primaryLabel;

  return (
    <>
      <header className="flex flex-col gap-2">
        <div className="flex h-navbar items-center">
          {step > 1 && (
            <button
              type="button"
              onClick={onBack}
              className="-ml-2 flex min-h-touch min-w-touch items-center gap-1 text-body text-tint"
            >
              <Icon name="chevron.right" className="size-5 rotate-180" />
              Back
            </button>
          )}
        </div>
        <div
          role="progressbar"
          aria-label={`Step ${step} of ${shownSteps}`}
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

      <h1 className="mt-2 text-large-title text-label">{definition.title}</h1>
      {note && (
        <p role="status" className="mt-1 text-subheadline text-label-secondary">
          {note}
        </p>
      )}

      <div className="mt-6 flex flex-1 flex-col gap-6">
        <Body answers={answers} onChange={(patch) => setAnswers((a) => ({ ...a, ...patch }))} />
        {/* The layout leaves room for one button in the bar; the plain button needs one more row. */}
        {secondary && <div aria-hidden="true" className="h-touch shrink-0" />}
      </div>

      <div className="fixed inset-x-0 bottom-0 z-10 border-t-(length:--spacing-hairline) border-separator bg-bar pb-[env(safe-area-inset-bottom)] backdrop-blur-bar">
        <div className="mx-auto flex max-w-readable flex-col gap-1 px-4 py-2">
          {failed && (
            <p role="alert" className="text-center text-footnote text-destructive">
              {SAVE_FAILED}
            </p>
          )}
          <Button block disabled={!canContinue} aria-busy={saving || undefined} onClick={() => onPrimary()}>
            {saving && step === STEP_COUNT && (
              <span
                aria-hidden="true"
                className="size-4 animate-spin rounded-capsule border-2 border-fill border-t-label-secondary"
              />
            )}
            {primaryLabel}
          </Button>
          {secondary && (
            <Button variant="plain" disabled={saving} onClick={() => onPrimary(secondary.note ?? null)}>
              {secondary.label}
            </Button>
          )}
        </div>
      </div>
    </>
  );
}
