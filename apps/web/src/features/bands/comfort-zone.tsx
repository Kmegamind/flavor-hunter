"use client";

import { useState } from "react";

import { Button, ListRow, ListSection, Sheet } from "../../ui";

import { BandRow } from "./band-row";
import type { ComfortZoneView } from "./model";
import { BANDS_HELP_TEXT, BANDS_HELP_TITLE, STILL_LEARNING } from "./wording";

export const ALL_FLAVORS_HREF = "/my-taste/flavors";

/**
 * "Your comfort zone" on My Taste (DESIGN 6.8 row 2; AC-05-05 to AC-05-12): a prominent header, a group of the six
 * band rows ending in "Show all flavors" (pushes All flavors), and under the group a plain "What do these mean?"
 * button that opens the explain sheet (medium detent, AC-05-10) and logs `bands_help_opened`. The My Taste screen
 * mounts it only after onboarding (AC-05-12). `view` null: the bands could not be read; no rows (no profile snapshot
 * stored yet): "Still learning."; one quiet line either way.
 */
export function ComfortZoneSection({ view }: { view: ComfortZoneView | null }) {
  const [helpOpen, setHelpOpen] = useState(false);

  if (!view || view.rows.length === 0) {
    return (
      <section className="flex flex-col">
        <h2 className="px-1 pb-2 text-title-3 text-label">Your comfort zone</h2>
        <p className="px-1 text-footnote text-label-secondary">
          {view ? `${STILL_LEARNING}.` : "Couldn't load your comfort zone."}
        </p>
      </section>
    );
  }

  function openHelp() {
    setHelpOpen(true);
    // A lost event never bothers the user.
    fetch("/api/my-taste/bands-help", { method: "POST" }).catch(() => {});
  }

  return (
    <div className="flex flex-col">
      <ListSection header="Your comfort zone" headerStyle="prominent">
        {view.rows.map((row) => (
          <BandRow key={row.dimension} row={row} />
        ))}
        <ListRow title="Show all flavors" href={ALL_FLAVORS_HREF} trailing="chevron" />
      </ListSection>
      <div className="px-1 pt-1">
        <Button variant="plain" onClick={openHelp}>
          {BANDS_HELP_TITLE}
        </Button>
      </div>
      <Sheet open={helpOpen} onClose={() => setHelpOpen(false)} title={BANDS_HELP_TITLE} detent="medium">
        <div className="flex flex-col gap-6 p-4">
          <p className="text-body text-label">{BANDS_HELP_TEXT}</p>
          <Button variant="prominent" block onClick={() => setHelpOpen(false)}>
            Got it
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
