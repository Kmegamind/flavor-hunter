import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { DishCard } from "../../../features/dish-card/dish-card";
import { OriginSection } from "../../../features/dish-card/origin";
import { pageTitle } from "@/lib/site";

import { COOK_CARDS, EAT_OUT_CARDS, ORIGIN_CARDS, type CardFixture } from "./fixtures";

export const metadata: Metadata = { title: pageTitle("Dish card"), robots: { index: false, follow: false } };

/**
 * Dev-only dish card page (issue #64): the shared card with made-up fixture dishes (./fixtures), for the e2e
 * screenshots and axe scan and for reviewers. Gated like /dev/ui: a 404 on the production deployment (VERCEL_ENV is
 * "production" there) and shown everywhere else. Public (no sign-in); it reads no session, no database and no user
 * data, so it cannot leak any.
 */
export default function DevCardPage() {
  if (process.env.VERCEL_ENV === "production") notFound();
  return (
    <main className="mx-auto flex w-full max-w-readable flex-col gap-8 px-margin pt-[calc(env(safe-area-inset-top)+var(--spacing)*4)] pb-24">
      <h1 className="text-large-title text-label">Dish card</h1>
      <Section title="Cook at home" cards={COOK_CARDS} />
      <Section title="Eat out" cards={EAT_OUT_CARDS} />
      <Section title="Origin kinds" cards={ORIGIN_CARDS} />
      <OriginDetail fixture={ORIGIN_CARDS[0]} />
    </main>
  );
}

/** The dish detail's Origin block for one fixture, as the detail sheet shows it under the card. */
function OriginDetail({ fixture: { id, card } }: { fixture: CardFixture }) {
  return (
    <section aria-label="Origin in the dish detail" data-testid={`${id}-detail`} className="flex flex-col gap-4">
      <h2 className="text-title-3 text-label">Origin in the dish detail</h2>
      <OriginSection
        origin={{
          place: card.place,
          originKind: card.originKind ?? null,
          inspiredBy: card.inspiredBy ?? [],
          originStory: card.originStory ?? null,
        }}
      />
    </section>
  );
}

function Section({ title, cards }: { title: string; cards: readonly CardFixture[] }) {
  return (
    <section aria-label={title} className="flex flex-col gap-4">
      <h2 className="text-title-3 text-label">{title}</h2>
      {cards.map((f) => (
        <div key={f.id} data-testid={f.id}>
          <DishCard card={f.card} slots={f.slots} />
        </div>
      ))}
    </section>
  );
}
