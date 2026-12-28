"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { MY_RULES_HREF } from "../../lib/routes";
import type { RecipeAnswer, RecipeDishRef, RecipeView } from "../../server/ai/recipe/recipe";
import { Button, Icon, buttonClasses } from "../../ui";

import { ChangePanel, CHANGE_FAILED, TOO_MANY_CHANGES, refusedMessage } from "./adjust/change-panel";
import { MAX_ADJUSTMENTS, sameAdjustment, type Adjustment } from "./adjust/adjustments";
import {
  localDay,
  myVersionApi,
  recipeApi,
  webSearchHref,
  type MyVersionAnswer,
  type MyVersionApi,
  type RecipeApi,
  type RecipeChanges,
} from "./api";
import { DEFAULT_SERVINGS, Loading, MAX_SERVINGS, MIN_SERVINGS, Recipe, Reminder } from "./recipe-screen";

/**
 * The Today card's recipe back (issue 254; DESIGN 5.7a; AC-08-25, AC-08-26, AC-02-29; recipe content and states
 * AC-08-15 to AC-08-20). It asks GET /api/recipe/my-version first: the server re-checks a saved My version against the
 * user's current rules every time (AC-08-16, AC-08-26) and answers it, a re-toned recipe, `none` or not eligible. With
 * `none` it asks POST /api/recipe for the dish's version, exactly as the Recipe screen does. Nothing here decides
 * anything about rules: a dish the server does not hand out shows no recipe, no My version and no Tweak it.
 *
 * "Tweak it" opens the AC-08-17 revise flow (./adjust/change-panel.tsx) in place; "Save as My version" stores the
 * shown recipe and its changes for the card's version (PUT /api/recipe/my-version). Servings and ticks persist for the
 * dish for the day as on the Recipe screen (AC-08-18, AC-08-19); the back's changes are not written to the day's
 * state: unsaved changes last only while the back is open, and "Back to card" or leaving Today drops them; a saved
 * My version stays (DESIGN 5.7a).
 *
 * Action row (DESIGN 5.7a): Eat this as wide as the front's, so "Back to card" starts where the front's Recipe button
 * starts; in the not-shown state there is no Eat this (AC-02-29, AC-08-26), only a spacer of the same width.
 */

export const SAVED_MY_VERSION = "Saved as My version";
export const SAVE_FAILED = "Couldn't save. Try again.";
/** A 409 that names no rule: the recipe could not be read for one of the user's rules (unknown composition). */
export const SAVE_UNCHECKED = "We couldn't check this recipe against your rules, so it wasn't saved.";

type Phase =
  | { kind: "loading" }
  | { kind: "ok"; recipe: RecipeView }
  | { kind: "failed" }
  | { kind: "unavailable" }
  | { kind: "not_eligible" };

type SaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "refused"; message: string }
  | { kind: "unchecked" }
  | { kind: "error" };

function phaseOf(answer: RecipeAnswer | null): Phase {
  if (!answer) return { kind: "failed" };
  switch (answer.status) {
    case "ok":
      return { kind: "ok", recipe: answer.recipe };
    case "unavailable":
      return { kind: "unavailable" };
    case "not_eligible":
      return { kind: "not_eligible" };
    default:
      return { kind: "failed" };
  }
}

export function RecipeBack({
  dish,
  eatThis,
  headingRef,
  style,
  eatThisStyle,
  onDone,
  api = recipeApi,
  myApi = myVersionApi,
  day,
}: {
  /** The card's dish: its id is the version id (AC-11-44). */
  dish: RecipeDishRef;
  /** The card's Eat this (the same button and states as on the front, AC-02-23). */
  eatThis: ReactNode;
  /** The back's heading, focused when the card turns to its back. */
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** The back's height and bottom padding (DESIGN 5.7a), from the card's flip. */
  style: CSSProperties | undefined;
  /** The front's Eat this width (DESIGN 5.7a), from the card's flip; the Eat this slot grows to fill when undefined. */
  eatThisStyle?: CSSProperties;
  /** Turns the card to its front ("Back to card", Escape). */
  onDone: () => void;
  api?: RecipeApi;
  myApi?: MyVersionApi;
  day?: string;
}) {
  const today = day ?? localDay();
  const headingId = useId();
  const panelId = useId();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [mine, setMine] = useState(false);
  const [adjustments, setAdjustments] = useState<readonly Adjustment[]>([]);
  const [dirty, setDirty] = useState(false);
  const [tweakOpen, setTweakOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [save, setSave] = useState<SaveState>({ kind: "idle" });
  const [servings, setServings] = useState(DEFAULT_SERVINGS);
  const [ticks, setTicks] = useState<ReadonlySet<string>>(new Set());
  const saving = useRef<Promise<void>>(Promise.resolve());
  /** Counts the changed recipes shown, so a save answer that arrives after a later change is ignored. */
  const recipeShown = useRef(0);

  const show = useCallback((answer: MyVersionAnswer | null) => {
    if (answer?.status === "none") return;
    const next = phaseOf(answer);
    setPhase(next);
    if (answer?.status === "ok") {
      const isMine = answer.myVersion === true;
      setAdjustments(answer.adjustments ?? []);
      setMine(isMine);
      // My version opens with its changes in the Tweak it panel (DESIGN 5.7a).
      if (isMine) setTweakOpen(true);
    }
  }, []);

  /** My version first, else the dish's recipe (`opened` on the first request of this turn); both checked by the server. */
  const loadRecipe = useCallback(
    (opened: boolean, live: () => boolean) =>
      myApi
        .read(dish.dishId)
        // Without an answer the back shows the dish's recipe, which the server checks as always.
        .catch((): MyVersionAnswer => ({ status: "none" }))
        .then(async (answer) => {
          if (!live()) return;
          if (answer.status !== "none") return show(answer);
          const recipe = await api.load(dish.dishId, opened).catch(() => null);
          if (live()) show(recipe);
        }),
    [api, myApi, dish.dishId, show],
  );

  useEffect(() => {
    let live = true;
    api
      .readState(dish.dishId, today)
      .catch(() => null)
      .then((state) => {
        if (!live || !state) return;
        setServings(state.servings);
        setTicks(new Set(state.ticks));
      });
    void loadRecipe(true, () => live);
    return () => {
      live = false;
    };
  }, [api, dish.dishId, today, loadRecipe]);

  function saveDay(next: { servings: number; ticks: readonly string[] }) {
    // One save at a time, in order; the day's applied changes on the Recipe screen are left as they are.
    saving.current = saving.current.then(() => api.saveState(dish.dishId, today, next)).catch(() => {});
  }

  function changeServings(delta: number) {
    const next = Math.min(MAX_SERVINGS, Math.max(MIN_SERVINGS, servings + delta));
    if (next === servings) return;
    setServings(next);
    saveDay({ servings: next, ticks: [...ticks].sort() });
  }

  function toggle(key: string) {
    const next = new Set(ticks);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setTicks(next);
    saveDay({ servings, ticks: [...next].sort() });
  }

  async function applyChanges(next: readonly Adjustment[], change?: Adjustment): Promise<boolean> {
    setBusy(true);
    setNotice(null);
    let answer: RecipeAnswer;
    try {
      answer = await api.load(dish.dishId, false, (change ? { adjustments: next, change } : { adjustments: next }) as RecipeChanges);
    } catch {
      setBusy(false);
      setNotice(CHANGE_FAILED);
      return false;
    }
    setBusy(false);
    switch (answer.status) {
      case "ok": {
        const applied = answer.adjustments ?? next;
        const forFour = (list: readonly Adjustment[]) => list.some((a) => a.kind === "chip" && a.chip === "for_4");
        const nextServings = forFour(applied) !== forFour(adjustments) ? answer.recipe.servings : servings;
        recipeShown.current += 1;
        setPhase({ kind: "ok", recipe: answer.recipe });
        setAdjustments(applied);
        setMine(false);
        setDirty(true);
        setSave({ kind: "idle" });
        // The day's ticks are shared with the Recipe screen (AC-08-19): a tweak here never wipes them.
        if (nextServings !== servings) {
          setServings(nextServings);
          saveDay({ servings: nextServings, ticks: [...ticks].sort() });
        }
        return true;
      }
      case "refused":
        setNotice(refusedMessage(answer.rules));
        return false;
      case "not_eligible":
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

  async function saveMine() {
    if (phase.kind !== "ok" || save.kind === "saving") return;
    setSave({ kind: "saving" });
    const shownRecipe = recipeShown.current;
    const result = await myApi.save(dish.dishId, adjustments, phase.recipe);
    // A change came back while saving: this answer is about the older recipe, so the screen ignores it.
    if (recipeShown.current !== shownRecipe) return;
    if (result.status === "saved") {
      setSave({ kind: "saved" });
      setMine(true);
      setDirty(false);
      // The Save button goes away: focus moves to the back's heading, not to the page (WCAG 2.4.3); the status line
      // announces the save.
      headingRef.current?.focus();
    } else if (result.status === "breaks_rules") {
      // Never "would break your rules ()": a 409 without a rule means the recipe could not be checked.
      setSave(result.rules.length > 0 ? { kind: "refused", message: refusedMessage(result.rules) } : { kind: "unchecked" });
    } else {
      setSave({ kind: "error" });
    }
  }

  /** Try again after a failed recipe: the whole lookup again, My version first (AC-08-20, AC-08-26). */
  function retry() {
    setPhase({ kind: "loading" });
    void loadRecipe(false, () => true);
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    // Escape while an input method composes text belongs to the composition.
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    onDone();
  }

  const showingMine = phase.kind === "ok" && mine;

  const savingNow = save.kind === "saving";
  const saved = save.kind === "saved" && !dirty;
  const offerSave = dirty && adjustments.length > 0 && !busy;
  // The save's outcome, in one status line that is in the page whenever the panel is (announced when it changes).
  const saveStatus = saved ? (
    <span className="flex items-center gap-1 text-label-secondary">
      <Icon name="checkmark" className="size-4 text-tint" />
      {SAVED_MY_VERSION}
    </span>
  ) : offerSave && save.kind === "refused" ? (
    save.message
  ) : offerSave && save.kind === "error" ? (
    SAVE_FAILED
  ) : offerSave && save.kind === "unchecked" ? (
    SAVE_UNCHECKED
  ) : null;

  const saveArea = (
    <div className="flex flex-col items-start gap-2 px-1">
      {offerSave && save.kind !== "unchecked" && (
        <Button variant="bordered-small" disabled={savingNow} aria-busy={savingNow || undefined} onClick={() => void saveMine()}>
          Save as My version
        </Button>
      )}
      <p role="status" className="flex items-center gap-1 text-footnote text-destructive empty:hidden">
        {saveStatus}
      </p>
      {offerSave && save.kind === "unchecked" && (
        // The shown recipe could not be checked: write it again with the same changes, never re-send the same one.
        <Button variant="bordered-small" onClick={() => void applyChanges(adjustments)}>
          Try again
        </Button>
      )}
    </div>
  );

  const tweakButton = (disabled: boolean) => (
    <Button
      variant="bordered-small"
      className="self-start"
      aria-expanded={tweakOpen}
      aria-controls={tweakOpen && !disabled ? panelId : undefined}
      disabled={disabled}
      onClick={() => setTweakOpen((open) => !open)}
    >
      Tweak it
    </Button>
  );

  const tweak = (
    <div className="flex flex-col gap-3">
      {tweakButton(busy)}
      {tweakOpen && (
        <div id={panelId} className="flex flex-col gap-3">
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
          {saveArea}
        </div>
      )}
    </div>
  );

  return (
    <section
      aria-labelledby={headingId}
      onKeyDown={onKeyDown}
      style={style}
      className="flex flex-col rounded-card bg-surface p-4"
    >
      <h3 ref={headingRef} id={headingId} tabIndex={-1} className="flex flex-col gap-0.5 pb-3">
        <span className="text-footnote text-label-secondary">{showingMine ? "My version" : "Recipe"}</span>
        <span className="sr-only">, </span>
        <span className="text-title-3 text-label">{dish.name}</span>
      </h3>

      {/* Grouped lists (ListSection's `ul.bg-surface`) sit on the inset surface: the card is already the surface
          (DESIGN 5.7a). The applied change chips stay on the card (5.5). */}
      <div
        aria-busy={phase.kind === "loading" || busy || undefined}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain pb-3 [&_[aria-busy=true]]:bg-surface-inset [&_ul.bg-surface]:rounded-control [&_ul.bg-surface]:bg-surface-inset [&_[data-part=change-field]]:bg-surface-inset"
      >
        {phase.kind === "loading" && (
          <>
            {/* Disabled, not absent, while the recipe loads (DESIGN 5.7a). */}
            {tweakButton(true)}
            <Loading />
          </>
        )}
        {phase.kind === "ok" && (
          <Recipe
            dish={dish}
            recipe={phase.recipe}
            servings={servings}
            ticks={ticks}
            onServings={changeServings}
            onToggle={toggle}
            busy={busy}
            changes={tweak}
            showName={false}
          />
        )}
        {phase.kind === "failed" && (
          <Unavailable title="Couldn't write this recipe">
            <Button variant="bordered" onClick={retry}>
              Try again
            </Button>
          </Unavailable>
        )}
        {phase.kind === "unavailable" && (
          <Unavailable title="Recipes aren't available right now">
            <a href={webSearchHref(dish.name)} target="_blank" rel="noopener noreferrer" className={buttonClasses("bordered")}>
              Search the web
            </a>
          </Unavailable>
        )}
        {phase.kind === "not_eligible" && (
          <Unavailable title="Nothing fits all your rules right now">
            <Link href={MY_RULES_HREF} className={buttonClasses("bordered")}>
              Review my rules
            </Link>
          </Unavailable>
        )}
        {phase.kind !== "not_eligible" && phase.kind !== "loading" && <Reminder />}
      </div>

      <div className="flex items-center gap-2 border-t-(length:--spacing-hairline) border-separator pt-3">
        {/* The same width as the front's Eat this, so "Back to card" sits where the front's Recipe button sits. Not
            shown: no Eat this (AC-02-29, AC-08-26), an empty slot keeps "Back to card" in place. */}
        <div style={eatThisStyle} className={`flex min-w-0 ${eatThisStyle ? "shrink-0" : "flex-1"}`}>
          {phase.kind !== "not_eligible" && eatThis}
        </div>
        {/* Fills the rest of the row (the front's Recipe and ⋯ spot); it never shrinks, so it never truncates. */}
        <Button variant="bordered" className={`whitespace-nowrap ${eatThisStyle ? "flex-1" : ""}`} onClick={onDone}>
          Back to card
        </Button>
      </div>
    </section>
  );
}

/** Compact content unavailable (DESIGN 5.12, no icon) inside the back's body. */
function Unavailable({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 py-6 text-center">
      <p className="text-headline text-label">{title}</p>
      {children}
    </div>
  );
}
