"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { Enrichment } from "../../../server/ai/enrich/enrich";

import { ToastProvider, useToast } from "../../../ui";
import { eatThisApi, type EatThisApi } from "../../eat-this/api";
import { EatThisProvider } from "../../eat-this/eat-this-state";
import { SwipeDetailSheet, type DetailAction } from "../detail/detail-sheet";
import { SwipeProgress, UndoButton } from "../progress/progress";
import { SwipeOutOfCards, SwipeRulesEmpty, SwipeTip } from "../states/swipe-states";
import { useSwipeTip } from "../states/tip";
import { freshTodayStartHref } from "../../today/start";
import type { PicksRefreshedChoice, PicksRefreshedView } from "../refreshed/model";
import { PicksRefreshedSheet } from "../refreshed/picks-refreshed-sheet";
import { UnavailableStub } from "./slots";
import { SwipeStack } from "./swipe-stack";
import type { SwipeActionKind, SwipeDeckCard, SwipeInputKind, SwipeView } from "./types";

/**
 * The Swipe screen (issue #73; docs/features/03-swipe.md; DESIGN 6.5): inline title, progress, the card stack with its
 * buttons, and the batch's end states. The server page builds the first view (src/app/(tabs)/swipe/page.tsx); each
 * swipe and undo goes to /api/swipe (issue #72) and the reply moves the deck. A new batch (Keep swiping) or a stale
 * batch (another tab moved on) reloads the page from the server.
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
  undo(batchId: string): Promise<SwipeApiResult>;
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
  undo: (batchId) => post("/api/swipe/undo", { batchId }),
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
}: {
  initial: SwipeView;
  api?: SwipeApi;
  /** Stand-in for the Eat this routes (tests, /dev/swipe); "I'm eating this now" runs the shared Eat this flow. */
  eatApi?: EatThisApi;
}) {
  return (
    <ToastProvider>
      <EatThisProvider api={eatApi}>
        <SwipeScreenBody initial={initial} api={api} />
      </EatThisProvider>
    </ToastProvider>
  );
}

function SwipeScreenBody({ initial, api }: { initial: SwipeView; api: SwipeApi }) {
  const router = useRouter();
  const toast = useToast();
  const [view, setView] = useState<SwipeView>(initial);
  const [detail, setDetail] = useState<SwipeDeckCard | null>(null);
  // A new view from the server (a reload, or card text that AI enrichment improved) replaces the current one in place:
  // cards keep their keys, so the top card updates without a loader or a remount (AC-03-22).
  const [shown, setShown] = useState(initial);
  // The Picks Refreshed sheet closes as soon as it is answered (issue #82); a new view opens the next one.
  const [refreshAnswered, setRefreshAnswered] = useState(false);
  if (initial !== shown) {
    setShown(initial);
    setView(initial);
    setRefreshAnswered(false);
  }
  const tip = useSwipeTip(view.kind === "batch" && view.firstVisit && view.swiped === 0);

  const reload = useCallback(() => router.refresh(), [router]);

  /** Applies an API answer to the view; false when the action did not go through. */
  const take = useCallback(
    (result: SwipeApiResult): boolean => {
      if (!result.ok) {
        if (result.stale) reload();
        else toast.show({ message: SAVE_FAILED });
        return false;
      }
      const state = result.state;
      if (state.kind === "applied") setRefreshAnswered(false);
      setView((current) => {
        if (state.kind === "applied") return { kind: "applied", refresh: state.refresh };
        if (state.kind === "out_of_cards") return state;
        if (current.kind !== "batch" || current.batchId !== state.batchId) return current;
        const actions = new Map(state.cards.map((c) => [c.position, c.action]));
        return {
          ...current,
          swiped: state.swiped,
          canUndo: state.canUndo,
          cards: current.cards.map((c) => ({ ...c, action: actions.get(c.position) ?? null })),
        };
      });
      if (state.kind === "batch" && view.kind === "batch" && state.batchId !== view.batchId) reload();
      return true;
    },
    [reload, toast, view],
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

  const onCommit = useCallback(
    async (action: SwipeActionKind, input: SwipeInputKind) => {
      if (!batch) return false;
      const top = batch.cards.find((c) => c.position > batch.swiped);
      if (!top) return false;
      const saved = take(await api.act({ batchId: batch.batchId, position: top.position, action, input }));
      // The tip goes away after the first action and never comes back (AC-03-21).
      if (saved && tip.show) tip.dismiss();
      return saved;
    },
    [api, batch, take, tip],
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
   * loading from the new profile; "Keep swiping" or dismissing closes the sheet and starts the next batch.
   */
  const onRefreshedChoice = useCallback(
    (choice: PicksRefreshedChoice) => {
      setRefreshAnswered(true);
      void api.refreshedChoice?.(choice);
      if (choice === "see_new_picks") router.push(freshTodayStartHref()); // a new token: a kept Today screen loads too (issue 206)
      else reload();
    },
    [api, reload, router],
  );

  const onUndo = useCallback(async () => {
    if (!batch || !batch.canUndo) return;
    take(await api.undo(batch.batchId));
  }, [api, batch, take]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-x-clip [overflow-clip-margin:var(--spacing-margin)]">
      <div className="grid h-navbar grid-cols-3 items-center">
        <span />
        <h1 className="text-center text-headline text-label">Swipe</h1>
        <div className="flex justify-end">
          {batch && <UndoButton canUndo={batch.canUndo} onUndo={() => void onUndo()} />}
        </div>
      </div>

      {batch && remaining.length > 0 && (
        <>
          <SwipeProgress swiped={batch.swiped} total={batch.total} />
          <div className="mt-4 flex min-h-0 flex-1 flex-col">
            <SwipeStack
              cards={remaining}
              onCommit={onCommit}
              onOpenDetail={openDetail}
              onUndo={() => void onUndo()}
              keyboard={detail === null}
              tip={tip.show ? <SwipeTip onDismiss={tip.dismiss} /> : null}
            />
          </div>
          <SwipeDetailSheet card={detail} onClose={() => setDetail(null)} onAction={onDetailAction} />
        </>
      )}
      {view.kind === "applied" && !refreshAnswered && (
        <PicksRefreshedSheet refresh={view.refresh} onChoose={onRefreshedChoice} />
      )}
      {(view.kind === "out_of_cards" || (batch && remaining.length === 0)) && (
        <SwipeOutOfCards onBack={() => router.push("/today")} />
      )}
      {view.kind === "rules_empty" && <SwipeRulesEmpty onReview={() => router.push(MY_RULES_HREF)} />}
      {view.kind === "unavailable" && <UnavailableStub onRetry={reload} />}
    </div>
  );
}
