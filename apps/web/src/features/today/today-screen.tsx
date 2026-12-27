"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";

import type { Hunger } from "../../engine/today/rank-today";
import type { TodayPicksRequest, TodayPicksResult } from "../../server/today/picks";
import type { TodayMode } from "../../server/today/sessions";
import { Button, ToastProvider } from "../../ui";
import { MenuCaptionProvider } from "../card-menu/captions";
import type { TodayBoard } from "../card-menu/today-card-menu";
import { EatThisProvider } from "../eat-this/eat-this-state";
import { requestReasons } from "../reasons/store";
import { homePickSegment, ModeControl, segmentOf, useTodayMode } from "../today-mode/today-mode";

import { requestTodayPicks } from "./api";
import { segmentSlots, type TodayPlace } from "./card-model";
import { dayTimeLine } from "./day-time";
import { TODAY_START_PARAM } from "./start";
import { DEFAULT_HUNGER } from "./hunger/hunger";
import { HungerControl } from "./hunger/hunger-control";
import { TodayEmptyState, TodayErrorState, TodayHomeNote } from "./states/today-states";
import { TodayCard, TodayCardPlaceholder } from "./TodayCard";

/**
 * The Today screen (issue #66; docs/features/02-today.md AC-02-01, AC-02-02, AC-02-03, AC-02-08; DESIGN 6.3).
 *
 * First open: large title, day/time line, "How hungry are you?" with Hungry selected and its helper line, "Show my
 * picks" and the hint. Tapping the button shows the mode toggle and one placeholder per slot at once, asks the
 * server for picks with the hunger level selected at that moment, and turns the button into a secondary "Refresh
 * picks". Each pick replaces its placeholder in place; a slot the answer leaves empty keeps its placeholder
 * (partial results). Changing the hunger level afterwards changes nothing until Refresh picks (AC-02-08).
 *
 * Arriving from the onboarding reveal (AC-01-23) or Swipe's "See new picks" (AC-03-18) with a `start` token: the
 * screen asks for picks at once, exactly as if "Show my picks" (or "Refresh picks") were tapped, and takes
 * `?start=` out of the address. Each new token loads once, also on a kept screen that handled an earlier one.
 *
 * The mode toggle, card slots and states are stubs in their own folders (today-mode/, reasons/, eat-this/,
 * card-menu/, swaps/, today/states/), so the issues that build them never edit this file.
 */

type Status = "idle" | "loading" | "ready" | "error";

export interface TodayScreenProps {
  /** The places table (name and flag per ISO code), read on the server. */
  readonly places: readonly TodayPlace[];
  /** Stand-in for POST /api/today/picks in tests. */
  readonly loadPicks?: (request: TodayPicksRequest) => Promise<TodayPicksResult>;
  /** Stand-in for the device clock in tests. */
  readonly now?: () => Date;
  /** The `?start=` token (./start.ts): load picks at once, once per token (AC-01-23, AC-03-18). */
  readonly start?: string | null;
  /** The Cook at home / Eat out choice the user last tapped (profiles.today_mode), or null for the default. */
  readonly storedMode?: TodayMode | null;
}

const subscribeNever = () => () => {};

export function TodayScreen({
  places,
  loadPicks = requestTodayPicks,
  now = () => new Date(),
  start = null,
  storedMode = null,
}: TodayScreenProps) {
  const [hunger, setHunger] = useState<Hunger>(DEFAULT_HUNGER);
  const [mode, setMode] = useTodayMode({ now, stored: storedMode });
  const [status, setStatus] = useState<Status>("idle");
  const [result, setResult] = useState<TodayPicksResult | null>(null);
  const latest = useRef(0);
  // Each load or refresh of picks drops the card captions (issue 227, AC-02-36).
  const [loads, setLoads] = useState(0);
  // What the card menu says where no toast does (a version pick, an Undo that brings a dish back; DESIGN 8).
  const [announcement, setAnnouncement] = useState("");
  // Local time is only known in the browser: the server renders no line, the browser fills it in (no live clock).
  const dayTime = useSyncExternalStore(subscribeNever, () => dayTimeLine(now()), () => null);

  async function showPicks() {
    const id = ++latest.current;
    const isRefresh = status !== "idle";
    setStatus("loading");
    setResult(null);
    setLoads((n) => n + 1);
    try {
      const answer = await loadPicks({ hunger, mode, isRefresh, utcOffsetMinutes: -now().getTimezoneOffset() });
      if (id !== latest.current) return; // a newer request owns the screen
      setResult(answer);
      setStatus("ready");
      // Why this for all six picks in one call, the other segment's too (issue #83, AC-08-10).
      requestReasons(answer.picks.map((p) => p.dish.dishId));
    } catch {
      if (id !== latest.current) return;
      setStatus("error");
    }
  }

  // Once per start token, even when React runs effects twice (Strict Mode). A kept screen that gets a new token
  // (Swipe's "See new picks" after the onboarding reveal's /today?start=1) loads again (issue 206).
  const startedToken = useRef<string | null>(null);
  useEffect(() => {
    if (start === null || startedToken.current === start) return;
    startedToken.current = start;
    const url = new URL(window.location.href);
    if (url.searchParams.has(TODAY_START_PARAM)) {
      url.searchParams.delete(TODAY_START_PARAM);
      window.history.replaceState(window.history.state, "", url);
    }
    void showPicks();
    // Only a new token starts this; showPicks comes from the render that carried it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start]);

  // The card menu asks for its picks again (board.reload): load them as Refresh picks does.
  const [reloads, setReloads] = useState(0);
  const handledReloads = useRef(0);
  useEffect(() => {
    if (handledReloads.current === reloads) return;
    handledReloads.current = reloads;
    void showPicks();
    // Only a new request starts this; showPicks comes from the render that carried it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloads]);

  const slots = segmentSlots(result?.picks ?? null, segmentOf(mode));
  // The card menu's Not for me puts the replacement (or, on Undo, the dish) in its slot (issue #71, AC-02-27).
  // A has_avoided that failed after its skip term was stored reloads the picks (AC-02-36, AC-07-18).
  const board: TodayBoard | undefined = result
    ? cardBoard(result, setResult, { reload: () => setReloads((n) => n + 1), announce: setAnnouncement })
    : undefined;

  // Toasts (one at a time, DESIGN 5.11, AC-06-15) and the Eat this state (issue #70) are shared by every card on the screen.
  const content = (
    <div className="flex flex-col pb-8">
      <h1 className="mt-2 pt-navbar text-large-title text-label">Today</h1>
      <p className="min-h-5 text-footnote text-label-secondary">{dayTime}</p>
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>

      <div className="mt-6 flex flex-col gap-4">
        <HungerControl value={hunger} onChange={setHunger} />
        {status === "idle" ? (
          <>
            <Button block onClick={showPicks}>
              Show my picks
            </Button>
            <p className="text-footnote text-label-secondary">Tell us how hungry you are and we&apos;ll pick 6 dishes.</p>
          </>
        ) : (
          <Button variant="bordered" block onClick={showPicks}>
            Refresh picks
          </Button>
        )}
      </div>

      {status !== "idle" && (
        <section aria-labelledby="today-picks-title" className="mt-8 flex flex-col gap-4">
          <h2 id="today-picks-title" className="text-title-3 text-label">
            Your picks
          </h2>
          {status === "error" ? (
            <TodayErrorState onRetry={showPicks} />
          ) : result?.empty ? (
            <TodayEmptyState />
          ) : (
            <>
              <ModeControl value={mode} onChange={setMode} homeSegment={homePickSegment(result)} />
              {result && <TodayHomeNote home={result.home} />}
              <ul className="flex flex-col gap-4">
                {slots.map((pick, i) => (
                  // The dish is part of the key, so a swap or a Not for me replacement cross-fades in (AC-02-21).
                  <li key={pick ? `${result?.sessionId}-${pick.slot}-${pick.dish.dishId}` : `placeholder-${i}`}>
                    {pick ? <TodayCard pick={pick} places={places} board={board} /> : <TodayCardPlaceholder />}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </div>
  );
  return (
    <ToastProvider>
      <EatThisProvider>
        {/* Card menu captions (DESIGN 5.7 item 10), keyed by session: new picks or leaving Today drop them. */}
        <MenuCaptionProvider resetKey={loads}>{content}</MenuCaptionProvider>
      </EatThisProvider>
    </ToastProvider>
  );
}

/**
 * Replaces the pick in one slot of the current session (null empties it); a newer session is left alone. Card captions
 * live in MenuCaptionProvider (../card-menu/captions.tsx), keyed by the card (session, slot and dish), so a swap or a
 * replacement in the slot shows none of the old card's.
 */
function cardBoard(
  result: TodayPicksResult,
  setResult: Dispatch<SetStateAction<TodayPicksResult | null>>,
  more: Pick<TodayBoard, "reload" | "announce">,
): TodayBoard {
  const sessionId = result.sessionId;
  return {
    ...more,
    sessionId,
    // The cards as shown: every replace (swap, version switch, Not for me) goes through `result`.
    shown: () => result.picks.map((p) => ({ slot: p.slot, dishId: p.dish.dishId })),
    replace: (slot, next) =>
      setResult((r) =>
        r?.sessionId === sessionId
          ? { ...r, picks: [...r.picks.filter((p) => p.slot !== slot), ...(next ? [next] : [])].sort((a, b) => a.slot - b.slot) }
          : r,
      ),
  };
}
