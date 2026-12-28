import Image from "next/image";
import { useId, type CSSProperties, type ReactNode } from "react";

import { CONTEXT_TAG_LABELS, type ContextTag } from "../../engine/today/tags";
import { Icon } from "../../ui";

import { dishFormIconSrc } from "./dish-form-icon";
import type { MetaLine } from "./meta";
import { OriginLine } from "./origin";
import type { CardOrigin } from "./origin-model";
import { ActionsStub, MenuStub, SwapsStub, WhyThisStub } from "./slots";
import { chooseCardText, type DishVersionLine } from "./version";

/**
 * The shared dish card body (issue #64; docs/features/02-today.md AC-02-14, DESIGN 5.7) used by Today, Swipe and
 * dish detail. It only shows what it is given: the caller builds the model from an eligible dish (dishes come only
 * from getEligibleDishes) and the places table (place name and flag; a place may have no flag). The card never
 * decides a place name, a tag or a reason itself.
 *
 * Order (AC-02-14): image tile, flag + place, at most one context tag, dish name, native-script name with `lang`,
 * description (chosen by chooseCardText in ./version.ts: a sentence-length version note, else the origin blurb, else
 * the description), meta line, Why this, up to 3 flavour rows, diet tags, safety
 * notes, Eat this / Recipe / ⋯, swaps. The place line carries the origin kind (option B, ./origin.tsx) on one line.
 * No distance, price or open status (AC-02-16). Each `data-part` marks one part for tests.
 */

/** One flavour row (DESIGN 5.7 item 6): level 0-5 is drawn as five dots and read as a word. */
export interface FlavourRowModel {
  readonly label: string;
  readonly level: 0 | 1 | 2 | 3 | 4 | 5;
  /** "just right" (inside the user's comfort zone) or "bolder than usual"; null for no note. */
  readonly note: "just_right" | "bolder" | null;
}

export interface DishCardModel extends Partial<CardOrigin> {
  /** Shared English name. */
  readonly name: string;
  /** Native-script name and its BCP 47 language, when the catalog knows it. */
  readonly nativeName: { readonly text: string; readonly lang: string } | null;
  readonly description: string;
  /** Food emoji for the image tile, shown only while `eatFormat` is not known (DESIGN 4.6 fallback order). */
  readonly emoji: string | null;
  /**
   * The dish's catalog `eat_format` (AC-11-42) for the tile's dish-form icon (AC-02-38, DESIGN 4.6); null or absent
   * until it is published. A value outside the 14 draws the plate icon.
   */
  readonly eatFormat?: string | null;
  /** 0-360, from the dish's cuisine region (DESIGN 4.6). */
  readonly tileHue: number;
  /** From the places table: display name, and the flag (null when the table gives none). */
  readonly place: { readonly name: string; readonly flag: string | null };
  readonly tag: ContextTag | null;
  /** From metaLine(); null omits the line. */
  readonly meta: MetaLine | null;
  /** The template (or AI) reason shown after "Why this". */
  readonly reason: string;
  readonly flavourRows: readonly FlavourRowModel[];
  /**
   * The version line (AC-02-14, AC-03-06): the version's label and note when the concept has more than one version;
   * null or absent draws nothing, and a null part draws no element.
   */
  readonly version?: DishVersionLine | null;
  // Origin (owner decision 2026-12-20, option B; from CardOrigin): originKind, inspiredBy, originStory and originBlurb.
  // Optional here so callers that do not know them yet show the card as before; the Today and Swipe models set them.
}

/** Parts filled by later issues. Missing slots fall back to the stubs in ./slots (diet tags and notes: nothing). */
export interface DishCardSlots {
  readonly reason: ReactNode;
  readonly dietTags: ReactNode;
  readonly safetyNotes: ReactNode;
  readonly actions: ReactNode;
  /** The ⋯ button inside the default actions row. */
  readonly menu: ReactNode;
  readonly swaps: ReactNode;
}

export const MAX_FLAVOUR_ROWS = 3;

const LEVEL_WORDS = ["none", "light", "mild", "medium", "strong", "very strong"] as const;
const NOTE_WORDS = { just_right: "just right", bolder: "bolder than usual" } as const;

const TAG_LOOK: Readonly<Record<ContextTag, string>> = {
  taste_of_home: "bg-accent text-on-accent",
  you_loved_this: "bg-tint-soft text-tint",
  new_for_you: "bg-pea-soft text-pea-text",
};

/**
 * Image tile (DESIGN 4.6, AC-02-38): a soft tint from the dish's cuisine region and one decorative picture, 55 % of
 * the tile's shorter side (its height: the tile is square or wider than tall). Picture order: the dish-form icon of
 * its `eat_format`; else (not published yet) the food emoji; else the plate icon. `wide` is the Today card's tile:
 * full card width, `--spacing-tile-lg` high (DESIGN 4.6 tile sizes, 5.7 item 1); `lg` is the Swipe card's tile:
 * `--spacing-tile-lg` square, 80 when the viewport is under 700 px high (43.75rem; DESIGN 5.8); every other surface
 * keeps tile-md.
 */
const TILE_SIZE = {
  md: "size-tile-md",
  wide: "h-tile-lg w-full",
  lg: "size-tile-lg [@media(max-height:43.75rem)]:size-20",
} as const;

function Tile({
  emoji,
  eatFormat,
  hue,
  size,
}: {
  emoji: string | null;
  eatFormat: string | null;
  hue: number;
  size: keyof typeof TILE_SIZE;
}) {
  const icon = eatFormat != null || emoji == null ? dishFormIconSrc(eatFormat) : null;
  return (
    <div
      data-part="tile"
      aria-hidden="true"
      className={`flex ${TILE_SIZE[size]} shrink-0 items-center justify-center rounded-control text-large-title text-label-secondary`}
      style={{ "--tile-hue": hue, background: "hsl(var(--tile-hue) var(--tile-saturation) var(--tile-lightness))" } as CSSProperties}
    >
      {icon ? (
        // Tiny vendored SVGs: served as they are, loaded at once (the card is on screen when it is drawn).
        <Image src={icon} alt="" width={32} height={32} unoptimized loading="eager" className="aspect-square h-11/20 w-auto" />
      ) : (
        emoji
      )}
    </div>
  );
}

function FlavourRows({ rows }: { rows: readonly FlavourRowModel[] }) {
  return (
    <ul data-part="flavour" aria-label="Flavor" className="flex flex-col rounded-control bg-surface-inset px-3 py-2">
      {rows.slice(0, MAX_FLAVOUR_ROWS).map((row) => {
        const spoken = `${row.label}: ${LEVEL_WORDS[row.level]}${row.note ? `, ${NOTE_WORDS[row.note]}` : ""}`;
        return (
          <li key={row.label} aria-label={spoken} className="flex h-7 items-center gap-3">
            <span className="w-28 shrink-0 text-subheadline text-label">{row.label}</span>
            <span aria-hidden="true" className="flex gap-1">
              {[1, 2, 3, 4, 5].map((i) => (
                <span key={i} className={`size-2 rounded-capsule ${i <= row.level ? "bg-label" : "bg-fill"}`} />
              ))}
            </span>
            {row.note && (
              <span className="inline-flex items-center gap-1 text-caption-1 font-semibold text-tint">
                {NOTE_WORDS[row.note]}
                {row.note === "just_right" && <Icon name="checkmark" />}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function DishCard({
  card,
  slots = {},
  wideTile = false,
  centredTile = false,
  clampDescription = true,
}: {
  card: DishCardModel;
  slots?: Partial<DishCardSlots>;
  /** The Today card's header (DESIGN 5.7 item 1): the wide tile, then the origin line under it. */
  wideTile?: boolean;
  /**
   * The Swipe card's header (DESIGN 5.8): the tile-lg tile centred, then the origin line under it at full width,
   * wrapping rather than truncating (DESIGN principle 7), so the top corners stay free for the Crave star.
   */
  centredTile?: boolean;
  /**
   * Today keeps a 3-line description; the Swipe card draws it in full (AC-03-06, polish A2). A description taken
   * from the version note is never clamped.
   */
  clampDescription?: boolean;
}) {
  const text = chooseCardText(card);
  const version = text.version;
  const nameId = useId();
  const menu = slots.menu ?? <MenuStub dishName={card.name} />;
  const tileSize = centredTile ? "lg" : wideTile ? "wide" : "md";
  const tile = <Tile emoji={card.emoji} eatFormat={card.eatFormat ?? null} hue={card.tileHue} size={tileSize} />;
  const originAndTag = (
    <div className="flex min-w-0 flex-col items-start gap-1">
      {/* One line whatever the origin kind: the kind adds a word, a shared dish lists its places, inline. */}
      <p
        data-part="origin"
        className={`max-w-full text-footnote text-label-secondary ${centredTile ? "" : "truncate"}`}
      >
        <OriginLine
          origin={{
            place: card.place,
            originKind: card.originKind ?? null,
            inspiredBy: card.inspiredBy ?? [],
            originStory: null,
          }}
          spoken
        />
      </p>
      {card.tag && (
        <span
          data-part="tag"
          className={`inline-flex h-6 items-center rounded-capsule px-2 text-caption-1 font-semibold ${TAG_LOOK[card.tag]}`}
        >
          {CONTEXT_TAG_LABELS[card.tag]}
        </span>
      )}
    </div>
  );
  return (
    <article aria-labelledby={nameId} className="flex flex-col gap-3 rounded-card bg-surface p-4">
      {centredTile ? (
        // Swipe: the tile centred, the origin line 12 under it (the card's gap).
        <>
          <div className="flex justify-center">{tile}</div>
          {originAndTag}
        </>
      ) : wideTile ? (
        // Wide tile across the card, the origin line 12 under it (the card's gap).
        <>
          {tile}
          {originAndTag}
        </>
      ) : (
        <div className="flex items-start gap-3">
          {tile}
          {originAndTag}
        </div>
      )}

      <div className="flex flex-col gap-0.5">
        <h3 id={nameId} data-part="name" className="text-title-2 text-label">
          {card.name}
        </h3>
        {card.nativeName && (
          <p data-part="native-name" lang={card.nativeName.lang} className="text-subheadline text-label-secondary">
            {card.nativeName.text}
          </p>
        )}
        {version?.label != null && (
          <p data-part="variant-label" className="text-subheadline font-semibold text-label">
            {version.label}
          </p>
        )}
        {version?.note != null && (
          <p data-part="version-note" className="text-footnote text-label-secondary">
            {version.note}
          </p>
        )}
      </div>

      <p
        data-part="description"
        className={`${clampDescription && !text.fromVersionNote ? "line-clamp-3 " : ""}text-body text-label`}
      >
        {text.description}
      </p>

      {card.meta && (
        <p data-part="meta" className="flex items-center gap-1 text-footnote text-label-secondary">
          {card.meta.icon === "fork" && <Icon name="fork.knife" />}
          {card.meta.text}
        </p>
      )}

      <div data-part="reason">{slots.reason ?? <WhyThisStub reason={card.reason} />}</div>

      {card.flavourRows.length > 0 && <FlavourRows rows={card.flavourRows} />}

      {slots.dietTags != null && <div data-part="diet-tags">{slots.dietTags}</div>}
      {slots.safetyNotes != null && <div data-part="safety-notes">{slots.safetyNotes}</div>}

      <div data-part="actions">{slots.actions ?? <ActionsStub menu={menu} />}</div>

      <div data-part="swaps">{slots.swaps ?? <SwapsStub />}</div>
    </article>
  );
}
