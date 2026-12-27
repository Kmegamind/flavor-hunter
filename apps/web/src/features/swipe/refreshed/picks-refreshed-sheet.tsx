"use client";

import { useEffect, useRef } from "react";

import { showTabBadge } from "../../../lib/tab-badge";
import { Button, Icon, Sheet } from "../../../ui";
import type { PicksRefreshedChoice, PicksRefreshedView } from "./model";

/**
 * The Picks Refreshed sheet (issues 82, 249 and 231 part 2; feature 03 AC-03-18, AC-03-19; DESIGN 6.6, 4.2.1
 * rule 2). It opens as soon as "Done" on the batch recap is saved, with no interstitial: at the large detent when a
 * tag or anchor changed, at the medium detent when the taste is steady. Top to bottom: the accent hero band (the only
 * accent on the sheet, `--color-accent`) from the sheet's top edge, under the grabber (DESIGN 6.6 step 3), holding
 * only the sparkles icon and the title in `--color-on-accent`, about
 * 35 % of the viewport at the large detent and about a third of the medium sheet; then the 1-2 template change lines
 * (or the steady line); then the two buttons on the surface (never on the band, 4.2.1 C4). The words come from the
 * server (src/server/swipe/taste-refresh.ts): no numbers or model terms. The band row and its slide are retired
 * (DESIGN 6.6 step 4); nothing moves but the sheet itself.
 *
 * "See new picks", "Keep swiping" and dismissing (scrim, Escape, drag down) each answer once through `onChoose`; the
 * screen decides where that goes. Opening the sheet also shows the My Taste tab's dot at once (the server has stored
 * the badge with the batch, AC-03-19).
 */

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

  const large = !refresh.steady;
  return (
    <Sheet
      open
      onClose={() => choose("dismissed")}
      title="Picks refreshed"
      titleHidden
      hero
      detent={large ? "large" : "medium"}
    >
      <div className="flex min-h-full flex-col">
        <div
          data-testid="refreshed-band"
          className={`-mx-4 -mt-4 flex shrink-0 flex-col justify-end gap-2 bg-accent p-4 ${
            // About 35 % of the viewport at the large detent (4.2.1 rule 2); at the medium detent it holds only the
            // icon and title (about a third of the sheet, 6.6), so the line and both buttons still fit below it.
            large ? "h-[calc(100dvh*35/100)]" : "pt-8"
          }`}
        >
          <Icon name="sparkles" className="size-7 text-on-accent" />
          <p ref={title} tabIndex={-1} className="text-title-1 text-on-accent outline-none">
            Picks refreshed
          </p>
        </div>
        <div className="mt-4 flex flex-col gap-1">
          {refresh.lines.map((line) => (
            <p key={line} className="text-body text-label">
              {line}
            </p>
          ))}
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
