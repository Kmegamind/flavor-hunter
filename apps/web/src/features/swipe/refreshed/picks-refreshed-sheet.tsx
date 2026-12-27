"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { showTabBadge } from "../../../lib/tab-badge";
import { Button, Icon, ListSection, Sheet } from "../../../ui";
import { BandRow } from "../../bands/band-row";
import type { BandRowView } from "../../bands/model";
import type { PicksRefreshedChoice, PicksRefreshedView } from "./model";

/**
 * The Picks Refreshed sheet (issue #82; feature 03 AC-03-18, AC-03-19; DESIGN 6.6, option A). It opens as soon as the
 * 10th action's answer arrives, with no interstitial: a large sheet with the sparkles icon, the title "Picks
 * refreshed", 1-2 template change lines (or the steady line), the most-changed band in a grouped list, and the two
 * buttons. The words come from the server (src/server/swipe/picks-refresh.ts): no numbers or model terms.
 *
 * The one animation: once the sheet has settled (`--duration-sheet`), the band slides from its old extent to its new
 * one (BandRow, `--duration-band`), the old extent staying as a dashed outline. Under Reduce Motion the band is drawn
 * at its new extent from the start, with the outline; nothing moves.
 *
 * "See new picks", "Keep swiping" and dismissing (scrim, Escape, drag down) each answer once through `onChoose`; the
 * screen decides where that goes. Opening the sheet also shows the My Taste tab's dot at once (the server has stored
 * the badge with the batch, AC-03-19).
 */

/** How long the sheet takes to present: `--duration-sheet` (DESIGN 4.5). */
export const SHEET_SETTLE_MS = 350;

const REDUCE_QUERY = "(prefers-reduced-motion: reduce)";

const prefersReducedMotion = () => typeof window !== "undefined" && window.matchMedia?.(REDUCE_QUERY).matches === true;

export function PicksRefreshedSheet({
  refresh,
  onChoose,
}: {
  refresh: PicksRefreshedView;
  onChoose: (choice: PicksRefreshedChoice) => void;
}) {
  const answered = useRef(false);
  const title = useRef<HTMLParagraphElement>(null);
  const choose = (choice: PicksRefreshedChoice) => {
    if (answered.current) return;
    answered.current = true;
    onChoose(choice);
  };

  useEffect(() => {
    showTabBadge("my-taste");
    // After the sheet's own focus move (a layout effect): the title is read first, then the lines (DESIGN 6.6).
    title.current?.focus();
  }, []);

  return (
    <Sheet open onClose={() => choose("dismissed")} title="Picks refreshed" titleHidden detent="large">
      <div className="flex min-h-full flex-col">
        <div className="flex flex-col">
          <Icon name="sparkles" className="size-7 text-accent" />
          <p ref={title} tabIndex={-1} className="mt-2 text-title-1 text-label outline-none">
            Picks refreshed
          </p>
          <div className="mt-2 flex flex-col gap-1">
            {refresh.lines.map((line) => (
              <p key={line} className="text-body text-label">
                {line}
              </p>
            ))}
          </div>
          {refresh.band && (
            <div className="mt-6">
              <ListSection>
                <SheetBand band={refresh.band} />
              </ListSection>
            </div>
          )}
        </div>
        <div className="mt-auto flex flex-col gap-3 pt-6">
          <Button block onClick={() => choose("see_new_picks")}>
            See new picks
          </Button>
          <Button block variant="bordered" onClick={() => choose("keep_swiping")}>
            Keep swiping
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

const noSubscribe = () => () => {};

/** The band row, held at its old extent until the sheet has settled, then moved to the new one (once). */
function SheetBand({ band }: { band: BandRowView }) {
  const reduce = useSyncExternalStore(noSubscribe, prefersReducedMotion, () => false);
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    if (reduce) return;
    const timer = setTimeout(() => setSettled(true), SHEET_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [reduce]);

  const row = settled || reduce || !band.previous ? band : { ...band, ...band.previous };
  return <BandRow row={row} />;
}
