"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import { Button, ErrorState, ListRow, ListSection, ToastProvider, useToast } from "../../ui";
import { shareDish } from "../card-menu/share";
import { SettingsBarButton } from "../settings/settings-bar-button";
import { FoodPassportSection } from "../passport/food-passport-section";
import type { PassportStampsView } from "../passport/model";

import { LEDGER_LIST_META, LEDGER_LISTS } from "../ledger/model";

import { readMyTasteCache, saveMyTasteCache } from "./cache";
import { FavouritesRow } from "./favourites-row";
import { HomeRow } from "./home-row";
import { IdentityCard } from "./identity-card";
import { CARD_TAGS, EMPTY_TASTE_PROFILE, type MyTasteResult, type MyTasteView } from "./model";
import { IDENTITY_SHARE_TITLE, identityShareText } from "./share";
import { TasteProfileSection, type TagActionsApi } from "./taste-profile-section";

/**
 * The My Taste screen (DESIGN 6.8; feature 05, issue #87, issue 253). Large title "My Taste", then in order: the
 * identity card, the Taste profile with its Food rules and Home parts (only after onboarding; the rules row is a slot
 * built in src/features/my-rules/, the Home row is built here from `view.homes`, issue 288), "My dishes" (a slot; a
 * stub without counts here) and "Food passport". No comfort zone, band or sweet spot (AC-05-05 to AC-05-12 retired).
 *
 * States (AC-05-25): a good load is also kept in this browser; a failed load shows that copy read-only with
 * "Couldn't refresh" under the title and Try again, or "Couldn't load your taste." with Try again when there is none.
 * Try again re-renders the page on the server.
 */
export function MyTasteScreen(props: {
  result: MyTasteResult;
  cacheOwner: string | null;
  /** The Food rules row of the Taste profile (a slot: built in src/features/my-rules/). */
  rulesRow?: ReactNode;
  /** "Recently eaten" in the Food passport section (a slot: built in src/features/feedback/recent/, issue #85). */
  recentlyEaten?: ReactNode;
  /** "My dishes" (a slot: built in src/features/ledger/, issue #90). */
  lists?: ReactNode;
  /** The Food passport stamps (issue #91, src/features/passport/); null or absent when they could not be read. */
  passport?: PassportStampsView | null;
  /** Stand-in for the tag routes in tests. */
  tagApi?: TagActionsApi;
}) {
  return (
    <ToastProvider>
      <Screen {...props} />
    </ToastProvider>
  );
}

function Screen({
  result,
  cacheOwner,
  rulesRow,
  recentlyEaten,
  lists,
  passport,
  tagApi,
}: {
  result: MyTasteResult;
  cacheOwner: string | null;
  rulesRow?: ReactNode;
  recentlyEaten?: ReactNode;
  lists?: ReactNode;
  passport?: PassportStampsView | null;
  tagApi?: TagActionsApi;
}) {
  const router = useRouter();
  const toast = useToast();
  const [cached, setCached] = useState<MyTasteView | null>(null);
  // Tags hidden with "Not right" on this screen: the Taste profile, the identity card and the share text all leave
  // them out at once, and Undo brings them back (round 4; AC-05-01, AC-05-03, AC-05-04, AC-12-20).
  const [hiddenTags, setHiddenTags] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (result.ok) {
      if (cacheOwner) saveMyTasteCache(cacheOwner, result.data);
    } else {
      // Browser storage exists only after mount, so the cached copy is read here.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setCached(readMyTasteCache(cacheOwner));
    }
  }, [result, cacheOwner]);

  const retry = () => router.refresh();
  const title = (
    <>
      <SettingsBarButton />
      <h1 className="mt-2 pt-navbar text-large-title text-label">My Taste</h1>
    </>
  );

  if (!result.ok && !cached) {
    return (
      <>
        {title}
        <ErrorState title="Couldn't load your taste." message="Check your connection and try again." onRetry={retry} />
      </>
    );
  }

  const loaded = result.ok ? result.data : cached!;
  const live = result.ok;
  // The card names the first CARD_TAGS tags still visible in the Taste profile, in its order.
  const view: MyTasteView = loaded.tasteProfile
    ? {
        ...loaded,
        tags: loaded.tasteProfile.tags
          .filter((t) => !hiddenTags.has(t.tagId))
          .slice(0, CARD_TAGS)
          .map((t) => t.name),
      }
    : loaded;

  async function share() {
    const outcome = await shareDish({ title: IDENTITY_SHARE_TITLE, text: identityShareText(view) });
    if (outcome === "copied") toast.show({ message: "Copied" });
    if (outcome === "shared" || outcome === "copied") {
      // A lost event never bothers the user.
      fetch("/api/my-taste/shared", { method: "POST" }).catch(() => {});
    }
  }

  return (
    <>
      {title}
      {!live && (
        <div className="mt-1 flex items-center justify-between gap-3">
          <p className="text-footnote text-label-secondary">Couldn&apos;t refresh</p>
          <Button variant="plain" onClick={retry}>
            Try again
          </Button>
        </div>
      )}
      <div className="mt-4 flex flex-col gap-8 pb-8">
        <IdentityCard view={view} onShare={live ? () => void share() : undefined} />

        {view.onboarded ? (
          <TasteProfileSection
            view={view.tasteProfile ?? EMPTY_TASTE_PROFILE}
            rulesRow={rulesRow}
            homeRow={<HomeRow homes={view.homes} />}
            favouritesRow={<FavouritesRow favourites={view.favourites ?? []} />}
            api={tagApi}
            hidden={hiddenTags}
            onHiddenChange={setHiddenTags}
          />
        ) : (
          // Before onboarding there is no Taste profile and no Home row (DESIGN 6.8 row 2, AC-05-31), but the Food
          // rules row still shows on My Taste (AC-05-13 has no onboarding condition): a skip term picked through
          // "Has something I don't eat" lists there (AC-05-29, 07 AC-07-26).
          rulesRow !== undefined && (
            <section className="flex flex-col">
              <h2 className="px-4 pb-1.5 text-footnote font-normal text-label-secondary">Food rules</h2>
              {rulesRow}
            </section>
          )
        )}

        {lists ?? (
          <ListSection header="My dishes" headerStyle="prominent">
            {LEDGER_LISTS.map((l) => (
              <ListRow key={l} title={LEDGER_LIST_META[l].title} />
            ))}
          </ListSection>
        )}

        {passport ? (
          <FoodPassportSection view={passport}>{recentlyEaten}</FoodPassportSection>
        ) : (
          <StubSection title="Food passport">
            <p className="px-1 text-footnote text-label-secondary">
              {view.nDishes === 0
                ? "Tap Eat this on a pick to collect your first stamp."
                : `${view.nDishes} ${view.nDishes === 1 ? "dish" : "dishes"} from ${view.nPlaces} ${view.nPlaces === 1 ? "place" : "places"}`}
            </p>
            {recentlyEaten && <div className="mt-4">{recentlyEaten}</div>}
          </StubSection>
        )}
      </div>
    </>
  );
}

/** A prominent section header (DESIGN 5.4) over content its own issue builds later. */
function StubSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col">
      <h2 className="px-1 pb-2 text-title-3 text-label">{title}</h2>
      {children}
    </section>
  );
}
