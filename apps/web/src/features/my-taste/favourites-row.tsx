import { MY_FAVOURITES_HREF } from "../../lib/routes";
import { ListRow, ListSection } from "../../ui";

/**
 * The Favourites row of the Taste profile on My Taste (issue 309; docs/features/05-my-taste.md AC-05-41; DESIGN 6.8
 * row 2 "Favourites part"): one row whose title is the user's onboarding favourites' names in position order joined by
 * " · ", or "No favourites"; a chevron pushes the Favourites screen (6.9b). Named "Favourites: {names}". The
 * "Favourites" header above it belongs to the Taste profile section. No accent (DESIGN 6.9b).
 */
export function FavouritesRow({ favourites }: { favourites: readonly { readonly name: string }[] }) {
  const title = favourites.length === 0 ? "No favourites" : favourites.map((f) => f.name).join(" · ");
  return (
    <ListSection>
      <ListRow title={title} label={`Favourites: ${title}`} trailing="chevron" href={MY_FAVOURITES_HREF} />
    </ListSection>
  );
}
