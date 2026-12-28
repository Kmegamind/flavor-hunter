"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { MY_RULES_HREF } from "../../lib/routes";
import type { RecipeAnswer, RecipeDishRef, RecipePart, RecipeView } from "../../server/ai/recipe/recipe";
import { ContentUnavailable, ErrorState, Icon, ListSection, PlaceholderCard, ToastProvider, buttonClasses } from "../../ui";
import type { EatThisApi } from "../eat-this/api";
import { EatThisButton } from "../eat-this/eat-this-button";
import { EatThisProvider } from "../eat-this/eat-this-state";

import { ChangePanel, CHANGE_FAILED, TOO_MANY_CHANGES, refusedMessage } from "./adjust/change-panel";
import { MAX_ADJUSTMENTS, sameAdjustment, type Adjustment } from "./adjust/adjustments";
import { localDay, recipeApi, webSearchHref, type RecipeApi, type RecipeChanges, type RecipeState } from "./api";
import { quantityText } from "./scale";

export type { RecipeApi } from "./api";

/**
 * The Recipe screen (issue 101; DESIGN 6.4; AC-02-29, AC-08-15 to AC-08-20, AC-07-15), pushed from a Today card's
 * Recipe button. The recipe comes from POST /api/recipe, which has already checked it against the user's rules
 * (AC-07-19): this screen never decides anything about rules. It shows placeholders until the recipe arrives, then
 * the dish name and facts, a servings stepper that rescales locally (AC-08-18), "Fitted to your rules", grouped
 * ingredients with "Check the label" marks (AC-08-16), numbered steps, tip, Serve with and the cross-contact reminder.
 * Ingredients and steps tick off and persist for that dish for the day (AC-08-19). Eat this sits in a bottom bar.
 * "Change anything..." and its quick chips (issue 102, AC-08-17, AC-07-21; ./adjust/) ask for the recipe again with
 * the changes; the server re-checks it, or refuses a change that would break a rule, and then this screen keeps the
 * recipe it had. Applied changes persist for that dish for the day with the ticks.
 */

export const ALLERGEN_REMINDER = "Check labels and ask the cook — we can't rule out cross-contact.";
export const WRITING = "Writing your recipe…";
export const DEFAULT_SERVINGS = 2;
export const MIN_SERVINGS = 1;
export const MAX_SERVINGS = 12;

const PART_HEADERS: Readonly<Record<RecipePart, string>> = { base: "The base", star: "The star", finish: "To finish" };

type Phase =
  | { kind: "loading" }
  | { kind: "ok"; dish: RecipeDishRef; recipe: RecipeView }
  | { kind: "failed"; dish: RecipeDishRef | null }
  | { kind: "unavailable"; dish: RecipeDishRef }
  | { kind: "not_eligible" };

function phaseOf(answer: RecipeAnswer): Phase {
  switch (answer.status) {
    case "ok":
      return { kind: "ok", dish: answer.dish, recipe: answer.recipe };
    case "failed":
    case "refused": // only an answer to a new change is refused; applyChanges handles that one
      return { kind: "failed", dish: answer.dish };
    case "unavailable":
      return { kind: "unavailable", dish: answer.dish };
    default:
      return { kind: "not_eligible" };
  }
}

export function RecipeScreen({
  dishId,
  api = recipeApi,
  eatApi,
  day,
}: {
  dishId: string;
  /** Stand-in for the recipe routes in tests. */
  api?: RecipeApi;
  /** Stand-in for the Eat this routes in tests. */
  eatApi?: EatThisApi;
  /** The user's local date; defaults to the device's. */
  day?: string;
}) {
  return (
    <ToastProvider placement="bottom">
      <EatThisProvider api={eatApi}>
        <RecipeBody dishId={dishId} api={api} day={day ?? localDay()} />
      </EatThisProvider>
    </ToastProvider>
  );
}

function RecipeBody({ dishId, api, day }: { dishId: string; api: RecipeApi; day: string }) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [servings, setServings] = useState(DEFAULT_SERVINGS);
  const [ticks, setTicks] = useState<ReadonlySet<string>>(new Set());
  const [adjustments, setAdjustments] = useState<readonly Adjustment[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const lastDish = useRef<RecipeDishRef | null>(null);
  const saving = useRef<Promise<void>>(Promise.resolve());

  // Sets the phase only once the answer is in; Try again shows the placeholders first (retry below).
  const load = useCallback(
    (opened: boolean, live: () => boolean = () => true, changes?: RecipeChanges) =>
      api.load(dishId, opened, changes).then(
        (answer) => {
          if (!live()) return;
          if (answer.status !== "not_eligible" && answer.status !== "refused") lastDish.current = answer.dish;
          if (answer.status === "ok") setAdjustments(answer.adjustments ?? []);
          setPhase(phaseOf(answer));
        },
        () => {
          if (live()) setPhase({ kind: "failed", dish: lastDish.current });
        },
      ),
    [api, dishId],
  );

  useEffect(() => {
    let live = true;
    // The day's state first: the recipe is asked for with the changes applied earlier today (issue 102).
    api
      .readState(dishId, day)
      .catch(() => null) // Without the saved state the screen starts fresh; ticking still works and saves.
      .then((state) => {
        if (!live) return;
        const saved = state?.adjustments ?? [];
        if (state) {
          setServings(state.servings);
          setTicks(new Set(state.ticks));
        }
        setAdjustments(saved);
        return load(true, () => live, saved.length > 0 ? { adjustments: saved } : undefined);
      });
    return () => {
      live = false;
    };
  }, [api, dishId, day, load]);

  function save(next: RecipeState) {
    // One save at a time, in order, so the last change wins.
    saving.current = saving.current.then(() => api.saveState(dishId, day, next)).catch(() => {});
  }

  function changeServings(delta: number) {
    const next = Math.min(MAX_SERVINGS, Math.max(MIN_SERVINGS, servings + delta));
    if (next === servings) return;
    setServings(next);
    save({ servings: next, ticks: [...ticks].sort(), adjustments });
  }

  function toggle(key: string) {
    const next = new Set(ticks);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setTicks(next);
    save({ servings, ticks: [...next].sort(), adjustments });
  }

  /** Asks for the recipe with `next` changes (AC-08-17); resolves true when the changed recipe is shown. */
  async function applyChanges(next: readonly Adjustment[], change?: Adjustment): Promise<boolean> {
    setBusy(true);
    setNotice(null);
    let answer: RecipeAnswer;
    try {
      answer = await api.load(dishId, false, change ? { adjustments: next, change } : { adjustments: next });
    } catch {
      setBusy(false);
      setNotice(CHANGE_FAILED);
      return false;
    }
    setBusy(false);
    switch (answer.status) {
      case "ok": {
        const applied = answer.adjustments ?? next;
        // "For 4 people" added or removed: the stepper follows the servings the recipe is written for.
        const forFour = (list: readonly Adjustment[]) => list.some((a) => a.kind === "chip" && a.chip === "for_4");
        const nextServings = forFour(applied) !== forFour(adjustments) ? answer.recipe.servings : servings;
        lastDish.current = answer.dish;
        setPhase(phaseOf(answer));
        setAdjustments(applied);
        setServings(nextServings);
        setTicks(new Set()); // new ingredients and steps start unticked
        save({ servings: nextServings, ticks: [], adjustments: applied });
        return true;
      }
      case "refused":
        // AC-07-21: the recipe and the changes stay as they were.
        setNotice(refusedMessage(answer.rules));
        return false;
      case "not_eligible":
        // The dish no longer fits the rules: hide it (AC-07-16).
        setPhase({ kind: "not_eligible" });
        return false;
      default:
        setNotice(CHANGE_FAILED);
        return false;
    }
  }

  function addChange(change: Adjustment): Promise<boolean> {
    if (adjustments.some((a) => sameAdjustment(a, change))) return Promise.resolve(true);
    if (adjustments.length >= MAX_ADJUSTMENTS) {
      setNotice(TOO_MANY_CHANGES);
      return Promise.resolve(false);
    }
    return applyChanges([...adjustments, change], change);
  }

  const dish = phase.kind === "ok" || phase.kind === "unavailable" ? phase.dish : phase.kind === "failed" ? phase.dish : null;

  return (
    <>
      <RecipeNavBar title={dish?.name ?? ""} />
      <div className="mt-2 flex flex-col gap-6 pb-6">
        {phase.kind === "loading" && <Loading />}
        {phase.kind === "ok" && (
          <Recipe
            dish={phase.dish}
            recipe={phase.recipe}
            servings={servings}
            ticks={ticks}
            onServings={changeServings}
            onToggle={toggle}
            busy={busy}
            changes={
              <ChangePanel
                adjustments={adjustments}
                busy={busy}
                notice={notice}
                onAdd={addChange}
                onRemove={(a) => void applyChanges(adjustments.filter((b) => !sameAdjustment(a, b)))}
                onOriginal={() => {
                  if (adjustments.length > 0) void applyChanges([]);
                }}
              />
            }
          />
        )}
        {phase.kind === "failed" && (
          <ErrorState
            title="Couldn't write this recipe"
            message="Something went wrong while writing it."
            onRetry={() => {
              setPhase({ kind: "loading" });
              void load(false, undefined, adjustments.length > 0 ? { adjustments } : undefined);
            }}
          />
        )}
        {phase.kind === "unavailable" && (
          <ContentUnavailable icon="fork.knife" title="Recipes aren't available right now">
            <a
              href={webSearchHref(phase.dish.name)}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonClasses("bordered", "mt-4")}
            >
              Search the web
            </a>
          </ContentUnavailable>
        )}
        {phase.kind === "not_eligible" && (
          <ContentUnavailable icon="tray" title="Nothing fits all your rules right now">
            <Link href={MY_RULES_HREF} className={buttonClasses("bordered", "mt-4")}>
              Review my rules
            </Link>
          </ContentUnavailable>
        )}
        {phase.kind !== "not_eligible" && phase.kind !== "loading" && <Reminder />}
      </div>
      {dish && <EatThisBar dish={dish} />}
    </>
  );
}

/** Inline title (the dish name, truncated) and a back button to the previous screen (DESIGN 5.1, 6.4). */
function RecipeNavBar({ title }: { title: string }) {
  return (
    <header className="grid h-navbar grid-cols-3 items-center">
      <Link
        href="/today"
        onClick={(event) => {
          // Back to the screen the user came from (system back); Today when the page was opened directly.
          if (window.history.length > 1) {
            event.preventDefault();
            window.history.back();
          }
        }}
        className="-ml-2 flex min-h-touch min-w-touch items-center gap-1 justify-self-start text-body text-tint"
      >
        <Icon name="chevron.right" className="size-5 rotate-180" />
        Back
      </Link>
      <h1 className="max-w-full justify-self-center truncate text-headline text-label">{title}</h1>
    </header>
  );
}

/** The loading placeholders and "Writing your recipe…" (AC-08-15); also the card recipe back's (DESIGN 5.7a). */
export function Loading() {
  return (
    <>
      <p className="flex items-center gap-2 px-1 text-footnote text-label-secondary">{WRITING}</p>
      <PlaceholderCard lines={2} tile={false} />
      <PlaceholderCard lines={4} tile={false} />
      <PlaceholderCard lines={4} tile={false} />
    </>
  );
}

/**
 * The recipe content (DESIGN 6.4 items 1 to 7), shared by this screen and the card recipe back (5.7a), where the
 * header already names the dish (`showName` false).
 */
export function Recipe({
  dish,
  recipe,
  servings,
  ticks,
  onServings,
  onToggle,
  busy,
  changes,
  showName = true,
}: {
  dish: RecipeDishRef;
  recipe: RecipeView;
  servings: number;
  ticks: ReadonlySet<string>;
  onServings: (delta: number) => void;
  onToggle: (key: string) => void;
  /** A changed recipe is being written: placeholders over the ingredients and steps (DESIGN 6.4). */
  busy: boolean;
  /** "Change anything…" and its chips (issue 102). */
  changes: ReactNode;
  /** False on the card back: its header already shows the dish name. */
  showName?: boolean;
}) {
  return (
    <>
      <div className="flex flex-col gap-1 px-1">
        {showName && <h2 className="text-title-2 text-label">{dish.name}</h2>}
        <p className="text-footnote text-label-secondary">
          {recipe.totalMin} min total {"·"} {recipe.handsOnMin} min hands-on {"·"} {recipe.difficulty}
        </p>
      </div>

      <ListSection>
        <li className="flex min-h-touch items-center justify-between gap-3 px-4 py-1.5">
          <span className="text-body text-label">Servings</span>
          <div role="group" aria-label="Servings" className="flex items-center rounded-capsule bg-fill">
            <StepperButton label="Fewer servings" disabled={servings <= MIN_SERVINGS} onClick={() => onServings(-1)}>
              {"−"}
            </StepperButton>
            <span aria-live="polite" className="min-w-6 text-center text-body text-label">
              {servings}
            </span>
            <StepperButton label="More servings" disabled={servings >= MAX_SERVINGS} onClick={() => onServings(1)}>
              <Icon name="plus" className="size-4" />
            </StepperButton>
          </div>
        </li>
      </ListSection>

      {recipe.tweaks.length > 0 && (
        <ListSection header="Fitted to your rules">
          {recipe.tweaks.map((tweak) => (
            <li key={tweak} className="flex min-h-touch items-center gap-3 px-4 py-3">
              <Icon name="checkmark" className="size-5 shrink-0 text-tint" />
              <span className="text-body text-label">{tweak}</span>
            </li>
          ))}
        </ListSection>
      )}

      {changes}

      {busy ? (
        <>
          <PlaceholderCard lines={4} tile={false} />
          <PlaceholderCard lines={4} tile={false} />
        </>
      ) : (
        <RecipeBodyParts recipe={recipe} servings={servings} ticks={ticks} onToggle={onToggle} />
      )}
    </>
  );
}

function RecipeBodyParts({
  recipe,
  servings,
  ticks,
  onToggle,
}: {
  recipe: RecipeView;
  servings: number;
  ticks: ReadonlySet<string>;
  onToggle: (key: string) => void;
}) {
  const indexed = recipe.ingredients.map((ingredient, i) => ({ ingredient, key: `i:${i}` }));
  return (
    <>
      {(Object.keys(PART_HEADERS) as RecipePart[]).map((part) => {
        const rows = indexed.filter((r) => r.ingredient.part === part);
        if (rows.length === 0) return null;
        return (
          <ListSection key={part} header={PART_HEADERS[part]}>
            {rows.map(({ ingredient, key }) => (
              <TickRow key={key} checked={ticks.has(key)} onToggle={() => onToggle(key)} lead={<CheckCircle checked={ticks.has(key)} />}>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className={`text-body ${ticks.has(key) ? "text-label-secondary" : "text-label"}`}>{ingredient.name}</span>
                  {ingredient.checkLabel && (
                    <span className="flex items-center gap-1 text-footnote text-warn-text">
                      <Icon name="exclamationmark.triangle" className="size-3.5 shrink-0" />
                      Check the label
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-footnote text-label-secondary">
                  {quantityText(ingredient, recipe.servings, servings)}
                </span>
              </TickRow>
            ))}
          </ListSection>
        );
      })}

      <ListSection header="Steps">
        {recipe.steps.map((step, i) => {
          const key = `s:${i}`;
          const done = ticks.has(key);
          return (
            <TickRow
              key={key}
              checked={done}
              onToggle={() => onToggle(key)}
              lead={
                <span className="flex size-6 shrink-0 items-center justify-center rounded-capsule bg-fill text-caption-1 font-bold text-label">
                  {done ? <Icon name="checkmark" className="size-3.5 text-tint" /> : i + 1}
                </span>
              }
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className={`text-callout ${done ? "text-label-secondary" : "text-label"}`}>{step.text}</span>
                <span className="text-footnote text-label-secondary">
                  {step.minutes} min{step.cue ? ` · ${step.cue}` : ""}
                </span>
              </span>
            </TickRow>
          );
        })}
      </ListSection>

      {(recipe.tip || recipe.serveWith) && (
        <ListSection>
          {recipe.tip && <InfoRow label="Tip" text={recipe.tip} />}
          {recipe.serveWith && <InfoRow label="Serve with" text={recipe.serveWith} />}
        </ListSection>
      )}
    </>
  );
}

function StepperButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-disabled={disabled || undefined}
      onClick={() => {
        if (!disabled) onClick();
      }}
      className="relative flex h-control w-touch items-center justify-center text-body text-label active:opacity-70 aria-disabled:text-label-secondary before:absolute before:top-1/2 before:left-0 before:h-touch before:w-full before:-translate-y-1/2 before:content-['']"
    >
      {children}
    </button>
  );
}

/** One tickable row: the whole row toggles (role checkbox), with a leading mark. */
function TickRow({
  checked,
  onToggle,
  lead,
  children,
}: {
  checked: boolean;
  onToggle: () => void;
  lead: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="group/row">
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        onClick={onToggle}
        className="flex w-full items-center gap-3 pl-4 text-left active:bg-fill"
      >
        {lead}
        <span className="flex min-h-touch min-w-0 flex-1 items-center gap-3 self-stretch border-b-(length:--spacing-hairline) border-separator py-3 pr-4 group-last/row:border-b-0">
          {children}
        </span>
      </button>
    </li>
  );
}

function CheckCircle({ checked }: { checked: boolean }) {
  return checked ? (
    <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded-capsule bg-tint text-on-tint">
      <Icon name="checkmark" className="size-3" strokeWidth={2.4} />
    </span>
  ) : (
    <span aria-hidden="true" className="size-5 shrink-0 rounded-capsule border-2 border-separator" />
  );
}

function InfoRow({ label, text }: { label: string; text: string }) {
  return (
    <li className="group/row flex flex-col gap-0.5 px-4 py-3">
      <span className="text-headline text-label">{label}</span>
      <span className="text-body text-label">{text}</span>
    </li>
  );
}

/** The cross-contact reminder (AC-07-15), with a warning symbol. */
export function Reminder() {
  return (
    <p className="flex items-start gap-1.5 px-1 text-footnote text-label-secondary">
      <Icon name="exclamationmark.triangle" className="mt-0.5 size-3.5 shrink-0" />
      <span>{ALLERGEN_REMINDER}</span>
    </p>
  );
}

/** The bottom action bar with Eat this (DESIGN 5.1; AC-02-29): the same button and states as on the card. */
function EatThisBar({ dish }: { dish: RecipeDishRef }) {
  return (
    <>
      {/* Room for the bar (button + its 8 px padding) so the last line is never under it. */}
      <div aria-hidden="true" className="h-button shrink-0 mb-4" />
      <div className="fixed inset-x-0 bottom-0 z-10 border-t-(length:--spacing-hairline) border-separator bg-bar pb-[env(safe-area-inset-bottom)] backdrop-blur-bar">
        <div className="mx-auto flex max-w-readable px-4 py-2">
          <EatThisButton className="w-full" dish={{ dishId: dish.dishId, name: dish.name }} source="recipe" />
        </div>
      </div>
    </>
  );
}
