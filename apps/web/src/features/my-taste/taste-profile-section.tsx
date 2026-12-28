"use client";

import { Fragment, useState, type ReactNode } from "react";

import { Icon, PlaceMark, useToast } from "../../ui";
import { COULDNT_SAVE, COULDNT_UNDO } from "../eat-this/stamp-toast";
import { Tile } from "../ledger/actions/ledger-row";

import type { TasteProfileView, TasteTagView } from "./model";

/**
 * The Taste profile section on My Taste (issue 253; docs/features/05-my-taste.md AC-05-28, AC-05-29; 12 AC-12-20;
 * DESIGN 6.8 row 2; PRD rules 3, 4 and 7).
 *
 * Prominent header "Taste profile", then one row per tag (at most 5, in the server's order): the tag name, a plain
 * "Not right" button, and the 2-3 example dishes joined by " · ", each Crave dish led by a filled star (read as
 * "Crave"). Rows are not tappable. "Not right" removes the row at once and shows "Tag hidden." with Undo (PRD rule 4);
 * a failed hide puts the row back. With no tag left the group lists the starting dishes under "Starting dishes". Under the
 * tags sits the "Food rules" part: its header and the rules row (a slot, src/features/my-rules/), then the "Home" part
 * (issue 288, AC-05-31): its header and the Home row (./home-row.tsx). No layer-1 number,
 * band or sweet spot is shown anywhere (AC-12-03). Needs a ToastProvider above.
 */

export interface TagActionsApi {
  hide(tagId: string): Promise<void>;
  unhide(tagId: string): Promise<void>;
}

async function post(path: string, body: unknown): Promise<void> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
}

/** POST /api/my-taste/tags/hide and /unhide (src/server/my-taste/tag-actions.ts). */
export const tagActionsApi: TagActionsApi = {
  hide: (tagId) => post("/api/my-taste/tags/hide", { tagId }),
  unhide: (tagId) => post("/api/my-taste/tags/unhide", { tagId }),
};

export const TAG_HIDDEN = "Tag hidden.";

export function TasteProfileSection({
  view,
  rulesRow,
  homeRow,
  favouritesRow,
  api = tagActionsApi,
  hidden: hiddenProp,
  onHiddenChange,
}: {
  view: TasteProfileView;
  /** The Food rules row (src/features/my-rules/summary-row.tsx). */
  rulesRow?: ReactNode;
  /** The Home row (./home-row.tsx, issue 288, AC-05-31), under the Food rules part with its "Home" header. */
  homeRow?: ReactNode;
  /** The Favourites row (./favourites-row.tsx, issue 309, AC-05-41), under the Home part with its "Favourites" header. */
  favouritesRow?: ReactNode;
  /** Stand-in for the tag routes in tests. */
  api?: TagActionsApi;
  /**
   * The tags hidden on this screen, when the parent holds them (My Taste: the identity card and the share text follow
   * them, round 4; AC-05-01, AC-05-03). Without it the section keeps its own set.
   */
  hidden?: ReadonlySet<string>;
  onHiddenChange?: (update: (prev: ReadonlySet<string>) => ReadonlySet<string>) => void;
}) {
  const toast = useToast();
  const [ownHidden, setOwnHidden] = useState<ReadonlySet<string>>(new Set());
  const hidden = hiddenProp ?? ownHidden;
  const setHidden = onHiddenChange ?? setOwnHidden;
  const setTag = (tagId: string, off: boolean) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (off) next.add(tagId);
      else next.delete(tagId);
      return next;
    });

  async function notRight(tag: TasteTagView) {
    setTag(tag.tagId, true);
    try {
      await api.hide(tag.tagId);
    } catch {
      setTag(tag.tagId, false);
      toast.show({ message: COULDNT_SAVE });
      return;
    }
    toast.show({
      message: TAG_HIDDEN,
      onUndo: () =>
        api.unhide(tag.tagId).then(
          () => setTag(tag.tagId, false),
          () => toast.show({ message: COULDNT_UNDO }),
        ),
    });
  }

  const tags = view.tags.filter((t) => !hidden.has(t.tagId));
  // Shown only when no tag is left, also after "Not right" hid the last one; Undo brings the tag back and hides them.
  const starting = tags.length === 0 ? view.startingDishes : [];

  return (
    <section className="flex flex-col">
      <h2 className="px-1 pb-2 text-title-3 text-label">Taste profile</h2>
      {tags.length > 0 && (
        <ul aria-label="Taste profile tags" className="overflow-hidden rounded-card bg-surface">
          {tags.map((tag) => (
            <li
              key={tag.tagId}
              className="flex flex-col gap-1 border-b-(length:--spacing-hairline) border-separator px-4 py-3 last:border-b-0"
            >
              <span className="flex items-center justify-between gap-3">
                <span className="text-headline text-label">{tag.name}</span>
                <button
                  type="button"
                  className="-my-3 -mr-1 min-h-touch min-w-touch shrink-0 px-1 text-subheadline text-tint active:opacity-70"
                  aria-label={`Not right: ${tag.name}`}
                  onClick={() => void notRight(tag)}
                >
                  Not right
                </button>
              </span>
              <span className="text-footnote text-label-secondary">
                {tag.examples.map((ex, i) => (
                  <Fragment key={ex.dishId}>
                    {i > 0 && " · "}
                    {ex.crave && (
                      <>
                        <span className="sr-only">Crave </span>
                        <Icon name="star" filled className="mr-0.5 inline align-middle text-pea-text" />
                      </>
                    )}
                    {ex.name}
                  </Fragment>
                ))}
              </span>
            </li>
          ))}
        </ul>
      )}
      {starting.length > 0 && (
        <>
          <h3 className="px-4 pb-1.5 text-footnote font-normal text-label-secondary">Starting dishes</h3>
          <ul aria-label="Starting dishes" className="overflow-hidden rounded-card bg-surface">
            {starting.map((d) => (
              <li key={d.dishId} className="group/row flex items-center gap-3 pl-4">
                <Tile hue={d.tileHue} />
                <span className="flex min-h-14 min-w-0 flex-1 flex-col justify-center gap-0.5 border-b-(length:--spacing-hairline) border-separator py-3 pr-4 group-last/row:border-b-0">
                  <span className="text-body text-label">{d.name}</span>
                  <span className="text-footnote text-label-secondary">
                    <PlaceMark flag={d.place.flag} /> {d.place.name}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {rulesRow !== undefined && (
        <div className="mt-2 flex flex-col">
          <h3 className="px-4 pb-1.5 text-footnote font-normal text-label-secondary">Food rules</h3>
          {rulesRow}
        </div>
      )}
      {homeRow !== undefined && (
        <div className="mt-2 flex flex-col">
          <h3 className="px-4 pb-1.5 text-footnote font-normal text-label-secondary">Home</h3>
          {homeRow}
        </div>
      )}
      {favouritesRow !== undefined && (
        <div className="mt-2 flex flex-col">
          <h3 className="px-4 pb-1.5 text-footnote font-normal text-label-secondary">Favourites</h3>
          {favouritesRow}
        </div>
      )}
    </section>
  );
}
