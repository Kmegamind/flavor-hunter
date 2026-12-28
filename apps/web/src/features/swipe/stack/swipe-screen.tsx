"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { Enrichment } from "../../../server/ai/enrich/enrich";

import { TASTE_CONSTANTS as K } from "../../../engine/config/taste-constants";
import { PlaceholderCard, ToastProvider, useToast } from "../../../ui";
import { eatThisApi, type EatThisApi } from "../../eat-this/api";
import { COULDNT_UNDO } from "../../eat-this/stamp-toast";
import { EatThisProvider } from "../../eat-this/eat-this-state";
import { SwipeDetailSheet, type DetailAction } from "../detail/detail-sheet";
import { SwipeProgress, UndoButton } from "../progress/progress";
import { pickerApi as fetchPickerApi, type PickerApi } from "../../picker/api";
import { BatchRecap, type RecapAnswer } from "../recap/batch-recap";
import { SwipeOutOfCards, SwipeRulesEmpty } from "../states/swipe-states";
import { freshTodayStartHref } from "../../today/start";
import type { PicksRefreshedChoice, PicksRefreshedView } from "../refreshed/model";
import { PicksRefreshedSheet } from "../refreshed/picks-refreshed-sheet";
import { UnavailableStub } from "./slots";
import { SWIPE_BUTTONS_HEIGHT, SwipeStack } from "./swipe-stack";
import type { SwipeActionKind, SwipeDeckCard, SwipeInputKind, SwipeView } from "./types";

/**
 * The Swipe screen (issue #73; docs/features/03-swipe.md; DESIGN 6.5): inline title, progress, the card stack with its
 * buttons, the batch recap once every card is answered (issue 249, AC-03-33), and the batch's end states. The server
 * page builds the first view (src/app/(tabs)/swipe/page.tsx); each swipe and undo goes to /api/swipe (issue #72) and
 * the reply moves the deck; "Done" on the recap goes to /api/swipe/done. Once Done has committed, the recap is
 * dismissed, Picks Refreshed opens, and the page is reloaded once from the server, which builds the next Swipe state
 * (next batch or out of cards) from the committed rows; the sheet stays open over it until answered (AC-03-17,
 * AC-03-18). A stale batch (another tab moved on) also reloads the page.
 */

/** What the Swipe API answers (src/server/swipe/swipe.ts SwipeState), as far as the screen reads it. */
export type SwipeApiState =
  | {
      readonly kind: "batch";
      readonly batchId: string;
      readonly cards: readonly { readonly position: number; readonly action: SwipeDeckCard["action"] }[];
      readonly swiped: number;
      readonly canUndo: boolean;
    }
  | { readonly kind: "applied"; readonly refresh: PicksRefreshedView }
  | { readonly kind: "out_of_cards" };

export type SwipeApiResult =
  { readonly ok: true; readonly state: SwipeApiState } | { readonly ok: false; readonly stale: boolean };

export interface SwipeApi {
  act(body: { batchId: string; position: number; action: SwipeActionKind; input: SwipeInputKind }): Promise<SwipeApiResult>;
  /**
   * Undo of the swipe on card `position`, the last answered card (AC-03-13). The server undoes it only while it is the
   * last live swipe and answers the current state unchanged when it is already undone, so a retry is safe (AC-03-38).
   */
  undo(batchId: string, position: number): Promise<SwipeApiResult>;
  /**
   * "Done" on the batch recap (issue 249, AC-03-17): applies the final answers; answers `applied` on success.
   * Optional only for stand-ins that never reach the recap; the app's API always has it.
   */
  done?(body: { batchId: string; answers: readonly RecapAnswer[] }): Promise<SwipeApiResult>;
  /** The detail sheet of a card opened (`swipe_detail_opened`, issue #81); fire and forget, never blocks the sheet. */
  detailOpened?(body: { batchId: string; position: number }): Promise<void>;
  /** The answer to the Picks Refreshed sheet (`picks_refreshed_choice`, issue #82); fire and forget. */
  refreshedChoice?(choice: PicksRefreshedChoice): Promise<void>;
  /** Native names and descriptions for the batch's cards (issue #98, AC-08-23); throws on failure (catalog text stays). */
  enrich?(dishIds: readonly string[]): Promise<readonly Enrichment[]>;
}

/** Cards with their enrichment applied: a native name and description replace the catalog text in place (AC-03-22). */
function withEnrichment(view: SwipeView, enrichment: ReadonlyMap<string, Enrichment>): SwipeView {
  if (view.kind !== "batch" || enrichment.size === 0) return view;
  return {
    ...view,
    cards: view.cards.map((c) => {
      const e = enrichment.get(c.dishId);
      if (!e) return c;
      const nativeName = e.nativeName ? { text: e.nativeName.text, lang: e.nativeName.lang } : c.card.nativeName;
      return { ...c, card: { ...c.card, nativeName, description: e.description?.text ?? c.card.description } };
    }),
  };
}

async function post(url: string, body: unknown): Promise<SwipeApiResult> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return { ok: true, state: (await res.json()) as SwipeApiState };
    return { ok: false, stale: res.status === 409 };
  } catch {
    return { ok: false, stale: false };
  }
}

export const fetchSwipeApi: SwipeApi = {
  act: (body) => post("/api/swipe/actions", body),
  undo: (batchId, position) => post("/api/swipe/undo", { batchId, position }),
  done: (body) => post("/api/swipe/done", body),
  async detailOpened(body) {
    try {
      await fetch("/api/swipe/detail", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch {
      // An event only: a lost one never gets in the user's way.
    }
  },
  async refreshedChoice(choice) {
    try {
      await fetch("/api/swipe/refreshed", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice }),
        // "See new picks" navigates away at once: the event still goes out.
        keepalive: true,
      });
    } catch {
      // An event only, as above.
    }
  },
  async enrich(dishIds) {
    const res = await fetch("/api/enrich", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dishIds }),
    });
    if (!res.ok) throw new Error(`/api/enrich answered ${res.status}`);
    const body = (await res.json()) as { enrichment?: Enrichment[] };
    return Array.isArray(body.enrichment) ? body.enrichment : [];
  },
};

export const SAVE_FAILED = "Couldn't save that swipe. Try again.";

/** Where "Review my rules" goes (AC-07-16): the one My rules route Today and the card menu use too. */
import { MY_RULES_HREF } from "../../../lib/routes";

export { MY_RULES_HREF };

export function SwipeScreen({
  initial,
  api = fetchSwipeApi,
  eatApi = eatThisApi,
  pickerApi = fetchPickerApi,
  progressLabel,
  onApplied,
  bottomInset,
  countedTotal,
  reloadView,
}: {
  initial: SwipeView;
  api?: SwipeApi;
  /** Stand-in for the Eat this routes (tests, /dev/swipe); "I'm eating this now" runs the shared Eat this flow. */
  eatApi?: EatThisApi;
  /** The shared picker behind the recap's two picker chips (AC-03-34); its picks travel with Done. */
  pickerApi?: PickerApi;
} & StackMode) {
  return (
    // Onboarding (onApplied) has no tab bar, so its toasts sit at the bottom; on every Swipe screen they sit above the
    // answer buttons, the screen's bottom action bar, so a failed save or Undo can be read and tried again (DESIGN 5.11).
    <ToastProvider
      placement={onApplied ? "bottom" : "tabbar"}
      offset={bottomInset ? `calc(${SWIPE_BUTTONS_HEIGHT} + ${bottomInset})` : SWIPE_BUTTONS_HEIGHT}
    >
      <EatThisProvider api={eatApi}>
        <SwipeScreenBody
          initial={initial}
          api={api}
          pickerApi={pickerApi}
          progressLabel={progressLabel}
          onApplied={onApplied}
          countedTotal={countedTotal}
          reloadView={reloadView}
        />
      </EatThisProvider>
    </ToastProvider>
  );
}

/** How the onboarding stack (step 5, AC-01-24, AC-01-25) differs from a later batch; a later batch passes neither. */
interface StackMode {
  /** The progress bar's accessible name: "Step 5 of 5" in onboarding (DESIGN 6.2 "Step 5 progress"). */
  progressLabel?: string;
  /**
   * Called once Done is applied, instead of Picks Refreshed and the next batch: onboarding opens the reveal there
   * (AC-01-25; AC-03-17 "after the onboarding batch the reveal shows instead").
   */
  onApplied?: (craves: readonly SwipeDeckCard[]) => void;
  /** Room the page keeps under the screen besides the safe area (a CSS length from tokens), so toasts clear the buttons. */
  bottomInset?: string;
  /**
   * Onboarding: the progress counts only answers that count, out of this many (ONBOARDING_CARDS); a No impression
   * leaves it where it is (AC-01-24; DESIGN 6.2 "Step 5 progress"). Without it the bar counts every card of the batch.
   */
  countedTotal?: number;
  /**
   * Onboarding: the dressed view again, after a stale answer or once the server added a card (the Swipe tab reloads the
   * page). `quiet`: a failed load answers `unavailable` without the flow's error view (a background card load, AC-01-28).
   */
  reloadView?: (options?: { readonly quiet?: boolean }) => Promise<SwipeView>;
}

function SwipeScreenBody({
  initial,
  api,
  pickerApi,
  progressLabel,
  onApplied,
  countedTotal,
  reloadView,
}: { initial: SwipeView; api: SwipeApi; pickerApi: PickerApi } & StackMode) {
  const router = useRouter();
  const toast = useToast();
  const [view, setView] = useState<SwipeView>(initial);
  const [detail, setDetail] = useState<SwipeDeckCard | null>(null);
  // A new view from the server (a reload, or card text that AI enrichment improved) replaces the current one in place:
  // cards keep their keys, so the top card updates without a loader or a remount (AC-03-22).
  const [shown, setShown] = useState(initial);
  // The Picks Refreshed sheet (issue #82): open from Done until it is answered, over whatever Swipe state is behind it.
  // A new view from the server does not close it: after Done that view is the next state the sheet presents over
  // (AC-03-17); only a view that is itself `applied` opens one.
  const [sheet, setSheet] = useState<PicksRefreshedView | null>(initial.kind === "applied" ? initial.refresh : null);
  // Done asked the server for the next state (one reload); answering the sheet then needs no second one (AC-03-18).
  const nextAsked = useRef(false);
  if (initial !== shown) {
    setShown(initial);
    setView(initial);
    if (initial.kind === "applied") setSheet(initial.refresh);
  }

  // The server's state again: the page on the Swipe tab; in onboarding step 5 the view the flow holds is loaded again
  // through `reloadView` and replaces this one as it is (a stale answer, AC-01-26, AC-03-23); the flow handles a load
  // that fails or brings no first batch.
  const reload = useCallback(() => {
    if (!reloadView) {
      router.refresh();
      return;
    }
    reloadView().then(
      (next) => {
        if (next.kind === "batch") setView(next);
      },
      () => {
        // The flow shows the error view with Try again.
      },
    );
  }, [reloadView, router]);

  // A new view from the server answers the reload Done asked for.
  useEffect(() => {
    nextAsked.current = false;
  }, [initial]);

  // How many API answers have gone through: an old "Try again" for a failed Undo is void once this moves (AC-03-38).
  const takenCount = useRef(0);
  // The cards that end Done in the Crave pile, in batch order: onboarding's reveal lists them (AC-01-21).
  const doneCraves = useRef<readonly SwipeDeckCard[]>([]);

  /**
   * Loads the text of a card the server added (onboarding step 5, AC-01-28) through `reloadView`. A background load
   * (`final` false) is quiet: when it fails the cards already here stay usable and nothing is shown. Once the user has
   * reached the missing card, a failed background load is tried again as the final load, and only when that one fails
   * does the flow show its error view, whose Try again resumes at the same card (AC-01-26). One load at a time.
   * Answers given while it loaded stay: the newer count of answered cards wins.
   */
  const cardLoading = useRef(false);
  const cardReached = useRef(false);
  const loadMissingCard = useCallback(
    function load(forBatch: string, final: boolean) {
      if (!reloadView || cardLoading.current) return;
      cardLoading.current = true;
      const retryWhenReached = () => {
        if (!final && cardReached.current) load(forBatch, true);
      };
      reloadView({ quiet: !final }).then(
        (next) => {
          cardLoading.current = false;
          if (next.kind !== "batch") {
            if (next.kind === "unavailable") retryWhenReached();
            return;
          }
          if (next.batchId !== forBatch) return;
          setView((current) => {
            if (current.kind !== "batch" || current.batchId !== next.batchId || current.swiped <= next.swiped) return next;
            const mine = new Map(current.cards.map((c) => [c.position, c.action]));
            return {
              ...next,
              swiped: current.swiped,
              canUndo: current.canUndo,
              cards: next.cards.map((c) => ({ ...c, action: mine.get(c.position) ?? c.action })),
            };
          });
        },
        () => {
          cardLoading.current = false;
          retryWhenReached();
        },
      );
    },
    [reloadView],
  );

  /** Applies an API answer to the view; false when the action did not go through. */
  const take = useCallback(
    (result: SwipeApiResult): boolean => {
      if (!result.ok) {
        if (result.stale) reload();
        else toast.show({ message: SAVE_FAILED });
        return false;
      }
      takenCount.current += 1;
      const state = result.state;
      if (state.kind === "applied" && onApplied) {
        // The onboarding batch: the reveal shows instead of Picks Refreshed; no next batch is built here (AC-01-25).
        onApplied(doneCraves.current);
        return true;
      }
      if (state.kind === "applied") {
        // The batch is applied (the transaction committed): the recap goes, the sheet opens, and the server builds the
        // next state from the committed rows, once (AC-03-17).
        setSheet(state.refresh);
        if (!nextAsked.current) {
          nextAsked.current = true;
          reload();
        }
      }
      setView((current) => {
        if (state.kind === "applied") return { kind: "applied", refresh: state.refresh };
        if (state.kind === "out_of_cards") return state;
        if (current.kind !== "batch" || current.batchId !== state.batchId) return current;
        const actions = new Map(state.cards.map((c) => [c.position, c.action]));
        // Onboarding replacements (AC-01-24): a No impression appends a card (its text arrives with the next view, see
        // below), and its Undo takes the card back; the batch never shrinks below ONBOARDING_CARDS this way.
        const grown = state.cards.length > current.cards.length;
        const trimmed = state.cards.length < current.cards.length && current.cards.length > K.ONBOARDING_CARDS;
        const kept = trimmed
          ? current.cards.filter((c) => c.position <= Math.max(state.cards.length, K.ONBOARDING_CARDS))
          : current.cards;
        return {
          ...current,
          swiped: state.swiped,
          canUndo: state.canUndo,
          total: grown || trimmed ? state.cards.length : current.total,
          cards: kept.map((c) => ({ ...c, action: actions.get(c.position) ?? null })),
        };
      });
      if (state.kind === "batch" && view.kind === "batch" && state.batchId !== view.batchId) reload();
      else if (state.kind === "batch" && view.kind === "batch" && state.cards.length > view.cards.length) {
        // A replacement or top-up card was added and its text is not here yet (AC-01-24, AC-01-27): fetch the dressed
        // view in the background (onboarding; again after every answer while it is missing, AC-01-28), or reload the
        // page (Swipe tab).
        if (reloadView) loadMissingCard(state.batchId, false);
        else reload();
      }
      return true;
    },
    [loadMissingCard, onApplied, reload, reloadView, toast, view],
  );

  // AI enrichment (issue #98, AC-08-23): one request per batch, when the batch is shown; cards show catalog text until
  // it arrives and then update in place. Kept apart from `view` so a reload of the same batch keeps it.
  const [enrichment, setEnrichment] = useState<ReadonlyMap<string, Enrichment>>(new Map());
  const enrichedBatch = useRef<string | null>(null);
  const batchId = view.kind === "batch" ? view.batchId : null;
  useEffect(() => {
    if (!batchId || view.kind !== "batch" || !api.enrich || enrichedBatch.current === batchId) return;
    enrichedBatch.current = batchId;
    api.enrich(view.cards.map((c) => c.dishId)).then(
      (answers) => setEnrichment(new Map(answers.map((e) => [e.dishId, e]))),
      () => {
        // Enrichment is an extra: the cards keep their catalog text.
      },
    );
    // Once per batch: the cards of one batch do not change, only their actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, batchId]);
  const shownView = useMemo(() => withEnrichment(view, enrichment), [view, enrichment]);

  const batch = shownView.kind === "batch" ? shownView : null;
  const remaining = batch ? batch.cards.filter((c) => c.position > batch.swiped) : [];
  // A replacement card whose text is still loading (onboarding, AC-01-24) is not the end of the batch yet.
  const waitingForCard = batch !== null && remaining.length === 0 && batch.cards.length < batch.total;
  const recap = batch && remaining.length === 0 && !waitingForCard ? batch : null;
  // Reaching a card whose text is still missing tries its load again, as the final try (AC-01-28): a load already on
  // its way does that itself when it fails.
  useEffect(() => {
    cardReached.current = waitingForCard;
    if (waitingForCard && batchId !== null) loadMissingCard(batchId, true);
  }, [waitingForCard, batchId, loadMissingCard]);
  // Step 5 counts only answers that count toward ONBOARDING_CARDS: a No impression does not (AC-01-24, DESIGN 6.2).
  const counted = batch && countedTotal !== undefined
    ? batch.cards.filter((c) => c.action !== null && c.action !== "no_impression" && c.action !== "curious").length
    : null;

  const onCommit = useCallback(
    async (action: SwipeActionKind, input: SwipeInputKind) => {
      if (!batch) return false;
      const top = batch.cards.find((c) => c.position > batch.swiped);
      if (!top) return false;
      return take(await api.act({ batchId: batch.batchId, position: top.position, action, input }));
    },
    [api, batch, take],
  );

  const openDetail = useCallback(
    (card: SwipeDeckCard) => {
      setDetail(card);
      if (batch) void api.detailOpened?.({ batchId: batch.batchId, position: card.position });
    },
    [api, batch],
  );

  /** An action from the detail sheet (AC-03-15, -16): the sheet closes and the card's swipe is recorded as `sheet`. */
  const onDetailAction = useCallback(
    async (action: DetailAction) => {
      setDetail(null);
      return onCommit(action, "sheet");
    },
    [onCommit],
  );

  /**
   * The Picks Refreshed answer (issue #82; AC-03-18; DESIGN 6.6 step 5): "See new picks" opens Today with picks
   * loading from the new profile; "Keep swiping" or dismissing closes the sheet onto the Swipe state already behind it
   * (the next batch Done asked for). Only an `applied` view that no Done reload is building yet asks for it here.
   */
  const onRefreshedChoice = useCallback(
    (choice: PicksRefreshedChoice) => {
      setSheet(null);
      void api.refreshedChoice?.(choice);
      if (choice === "see_new_picks") router.push(freshTodayStartHref()); // a new token: a kept Today screen loads too (issue 206)
      else if (view.kind === "applied" && !nextAsked.current) {
        nextAsked.current = true;
        reload();
      }
    },
    [api, reload, router, view.kind],
  );

  /** "Done" on the recap (AC-03-17): true when the batch was applied; the recap shows its own failure toast. */
  const onDone = useCallback(
    async (answers: RecapAnswer[]): Promise<boolean> => {
      if (!batch || !api.done) return false;
      const final = new Map(answers.map((a) => [a.position, a.action as string]));
      doneCraves.current = batch.cards.filter((c) => (final.get(c.position) ?? c.action) === "crave");
      const result = await api.done({ batchId: batch.batchId, answers });
      if (!result.ok) {
        if (result.stale) reload();
        return false;
      }
      return take(result);
    },
    [api, batch, reload, take],
  );

  /**
   * Undo (AC-03-13) names the last answered card. While one is on its way, another tap waits for it (a double tap undoes
   * one swipe). A failed Undo leaves the card and progress as they were and shows the failure toast with "Try again",
   * which re-sends the same Undo (AC-03-38); once anything else has gone through since, that old Try again does nothing.
   */
  const undoing = useRef(false);
  const sendUndo = useCallback(
    (batchId: string, position: number) => {
      const attempt = async (): Promise<void> => {
        if (undoing.current) return;
        undoing.current = true;
        const result = await api.undo(batchId, position).finally(() => {
          undoing.current = false;
        });
        if (result.ok || result.stale) {
          take(result);
          return;
        }
        const epoch = takenCount.current;
        toast.show({
          message: COULDNT_UNDO,
          undoLabel: "Try again",
          onUndo: () => {
            if (takenCount.current === epoch) void attempt();
          },
        });
      };
      return attempt();
    },
    [api, take, toast],
  );
  const onUndo = useCallback(async () => {
    if (!batch || !batch.canUndo) return;
    await sendUndo(batch.batchId, batch.swiped);
  }, [batch, sendUndo]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-x-clip [overflow-clip-margin:var(--spacing-margin)]">
      <div className="grid h-navbar grid-cols-3 items-center">
        <span />
        <h1 className="text-center text-headline text-label">Swipe</h1>
        <div className="flex justify-end">
          {/* Undo is hidden on the recap: moving a dish between piles is the correction (DESIGN 5.8a). */}
          {batch && remaining.length > 0 && <UndoButton canUndo={batch.canUndo} onUndo={() => void onUndo()} />}
        </div>
      </div>

      {/* Step 5's bar stays on the recap, full after the 10th counted answer (AC-01-24, DESIGN 6.2 "Step 5 progress"). */}
      {batch && (remaining.length > 0 || counted !== null) && (
        <SwipeProgress swiped={counted ?? batch.swiped} total={countedTotal ?? batch.total} label={progressLabel} />
      )}
      {batch && remaining.length > 0 && (
        <>
          <div className="mt-4 flex min-h-0 flex-1 flex-col">
            <SwipeStack
              cards={remaining}
              onCommit={onCommit}
              onOpenDetail={openDetail}
              onUndo={() => void onUndo()}
              keyboard={detail === null}
              edgeLabels={batch.firstBatch}
            />
          </div>
          <SwipeDetailSheet card={detail} onClose={() => setDetail(null)} onAction={onDetailAction} />
        </>
      )}
      {waitingForCard && <PlaceholderCard lines={4} />}
      {sheet && <PicksRefreshedSheet refresh={sheet} onChoose={onRefreshedChoice} />}
      {recap && (
        // Every card answered: the recap, before anything is applied (AC-03-17, AC-03-33). Keyed by batch, so a new
        // batch starts a fresh recap; once Done commits it is gone for good. Under step 5's bar it keeps the stack's gap.
        <div className={counted !== null ? "mt-4 flex min-h-0 flex-1 flex-col" : "contents"}>
          <BatchRecap key={recap.batchId} cards={recap.cards} pickerApi={pickerApi} onDone={onDone} />
        </div>
      )}
      {view.kind === "out_of_cards" && <SwipeOutOfCards onBack={() => router.push("/today")} />}
      {view.kind === "rules_empty" && <SwipeRulesEmpty onReview={() => router.push(MY_RULES_HREF)} />}
      {view.kind === "unavailable" && <UnavailableStub onRetry={reload} />}
    </div>
  );
}
