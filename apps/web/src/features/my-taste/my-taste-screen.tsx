"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import { Button, ErrorState, ListRow, ListSection, ToastProvider, useToast } from "../../ui";
import { shareDish } from "../card-menu/share";
import { SettingsBarButton } from "../settings/settings-bar-button";
import { FoodPassportSection } from "../passport/food-passport-section";
import type { PassportStampsView } from "../passport/model";

import { readMyTasteCache, saveMyTasteCache } from "./cache";
import { IdentityCard } from "./identity-card";
import type { MyTasteResult, MyTasteView } from "./model";
import { IDENTITY_SHARE_TITLE, identityShareText } from "./share";

/**
 * The My Taste screen (DESIGN 6.8; feature 05, issue #87). Large title "My Taste", then in order: the identity card,
 * "Your comfort zone" (only after onboarding, AC-05-12), the My rules summary row (a slot: the row is built in
 * src/features/my-rules/), "Your lists" and "Food passport". The comfort zone, lists and passport are stubs here;
 * their issues fill them in.
 *
 * States (AC-05-25): a good load is also kept in this browser; a failed load shows that copy read-only with
 * "Couldn't refresh" under the title and Try again, or "Couldn't load your taste." with Try again when there is none.
 * Try again re-renders the page on the server.
 */
export function MyTasteScreen(props: {
  result: MyTasteResult;
  cacheOwner: string | null;
  rulesRow?: ReactNode;
  /** "Your comfort zone" (a slot: built in src/features/bands/, issue #88); shown only after onboarding. */
  comfortZone?: ReactNode;
  /** "Recently eaten" in the Food passport section (a slot: built in src/features/feedback/recent/, issue #85). */
  recentlyEaten?: ReactNode;
  /** "Your lists" (a slot: built in src/features/ledger/, issue #90). */
  lists?: ReactNode;
  /** The Food passport stamps (issue #91, src/features/passport/); null or absent when they could not be read. */
  passport?: PassportStampsView | null;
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
  comfortZone,
  recentlyEaten,
  lists,
  passport,
}: {
  result: MyTasteResult;
  cacheOwner: string | null;
  rulesRow?: ReactNode;
  comfortZone?: ReactNode;
  recentlyEaten?: ReactNode;
  lists?: ReactNode;
  passport?: PassportStampsView | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const [cached, setCached] = useState<MyTasteView | null>(null);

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

  const view = result.ok ? result.data : cached!;
  const live = result.ok;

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

        {view.onboarded &&
          (comfortZone ?? (
            <StubSection title="Your comfort zone">
              <p className="px-1 text-footnote text-label-secondary">Coming soon.</p>
            </StubSection>
          ))}

        {rulesRow}

        {lists ?? (
          <ListSection header="Your lists" headerStyle="prominent">
            <ListRow title="Loved" />
            <ListRow title="Want to try" />
            <ListRow title="Not for me" />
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
