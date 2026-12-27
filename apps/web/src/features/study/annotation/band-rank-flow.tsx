"use client";

import { useEffect, useId, useReducer, useRef, useState } from "react";

import { Button, ContentUnavailable, Icon, ListRow, ListSection, PlaceMark } from "../../../ui";
import {
  BAND_BY_KEY,
  BANDS,
  bandOfScore,
  bandRange,
  bandRankReducer,
  bandsToOrder,
  emptyBandRank,
  isPlaced,
  toBandAnswers,
  type BandChoice,
  type BandKey,
} from "./band-rank";
import {
  ANNOTATION_DIMENSIONS,
  NOTE_MAX_LENGTH,
  SERVING_TEMPERATURE_KEY,
  SERVING_TEMPERATURES,
  SURE_LEVELS,
  type SureLevel,
} from "./rubric";

/**
 * Band-and-rank annotation (owner decision 2026-12-20, feature 11, AC-11-34). First the rater marks, once, the study
 * dishes they have not eaten. Then one screen per dimension (the server decides which: the first unfinished one,
 * so a reload resumes there), over the eaten dishes in the rater's own order:
 *   1. each dish goes in a band, or "Can't judge"; the dimension's two rubric anchors are shown at their bands;
 *   2. each of A little, Clear and Strong holding 2 or more dishes is put in order, most at the top, with Move up /
 *      Move down buttons (keyboard and screen reader friendly; no drag needed);
 *   3. "How sure are you?" and an optional note, once for the dimension.
 * Serving temperature has 5 categories and no order step. Catalog (LLM) values never reach this screen; the server
 * derives the scores (src/server/study/band-rank.ts).
 */

export interface BandRankFlowDish {
  readonly dishId: string;
  readonly name: string;
  readonly variantLabel: string | null;
  readonly place: { readonly iso2: string; readonly displayName: string; readonly flag: string | null } | null;
  readonly description: string;
}

/** The server's BandRankState (src/server/study/band-rank.ts) without the onboarding case. */
export type BandRankFlowState =
  | { readonly status: "eaten"; readonly dishes: readonly BandRankFlowDish[] }
  | {
      readonly status: "dimension";
      readonly index: number;
      readonly total: number;
      readonly dimension: string;
      readonly dishes: readonly BandRankFlowDish[];
    }
  | { readonly status: "done"; readonly eaten: number };

export type DimensionAnswer = {
  dimension: string;
  answers: (
    | { dishId: string; band: BandKey; position: number | null; bandSize: number | null }
    | { dishId: string; category: number }
  )[];
  sure: SureLevel | null;
  note: string | null;
};

type SaveResult = { ok: true; state: BandRankFlowState } | { ok: false };
export type SaveEaten = (notEaten: string[]) => Promise<SaveResult>;
export type SaveDimension = (answer: DimensionAnswer) => Promise<SaveResult>;

export const SAVE_FAILED = "We couldn't save your answers. Try again.";
const CANT_JUDGE = "Can't judge";

function DishMeta({ dish }: { dish: BandRankFlowDish }) {
  if (!dish.variantLabel && !dish.place) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-footnote text-label-secondary">
      {dish.variantLabel && <span>{dish.variantLabel}</span>}
      {dish.place && (
        <span className="flex items-center gap-1.5">
          <PlaceMark flag={dish.place.flag} />
          <span>{dish.place.displayName}</span>
        </span>
      )}
    </span>
  );
}

function Progress({ index, total }: { index: number; total: number }) {
  const percent = (index / total) * 100;
  return (
    <header className="flex flex-col gap-2">
      <p className="text-subheadline text-label-secondary">{`${index} of ${total}`}</p>
      <div
        role="progressbar"
        aria-label={`Dimension ${index} of ${total}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-track w-full overflow-hidden rounded-capsule bg-fill"
      >
        <div
          className="h-full rounded-capsule bg-label transition-[width] duration-(--duration-fast)"
          style={{ width: `${percent}%` }}
        />
      </div>
    </header>
  );
}

function Failed({ failed }: { failed: boolean }) {
  return failed ? (
    <p role="alert" className="text-footnote text-destructive">
      {SAVE_FAILED}
    </p>
  ) : null;
}

// ------------------------------------------------------------------ eaten screen

function EatenScreen({
  dishes,
  saving,
  failed,
  onSave,
}: {
  dishes: readonly BandRankFlowDish[];
  saving: boolean;
  failed: boolean;
  onSave: (notEaten: string[]) => void;
}) {
  const [notEaten, setNotEaten] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string, on: boolean) =>
    setNotEaten((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  return (
    <div className="flex flex-1 flex-col gap-6 pt-4 pb-4">
      <header className="flex flex-col gap-2">
        <h1 className="text-title-1 text-label">Which dishes have you not eaten?</h1>
        <p className="text-body text-label-secondary">
          Tick every dish you have never eaten. You&apos;ll only describe the ones you know, one taste or texture at a
          time. You answer this once.
        </p>
      </header>
      <ListSection
        header={`${dishes.length} dishes`}
        footer={`You've eaten ${dishes.length - notEaten.size} of ${dishes.length}.`}
      >
        {dishes.map((d) => (
          <ListRow
            key={d.dishId}
            title={d.name}
            subtitle={
              <span className="flex flex-col gap-0.5">
                <DishMeta dish={d} />
                <span>{d.description}</span>
              </span>
            }
            selection={{ kind: "checkbox", checked: notEaten.has(d.dishId), onCheckedChange: (on) => toggle(d.dishId, on) }}
          />
        ))}
      </ListSection>
      <section className="flex flex-col gap-2" aria-live="polite">
        <Failed failed={failed} />
        <Button block disabled={saving} onClick={() => onSave(dishes.map((d) => d.dishId).filter((id) => notEaten.has(id)))}>
          Continue
        </Button>
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ dimension screen

interface Option {
  readonly value: BandChoice | number;
  readonly label: string;
  readonly sub: string | null;
  readonly name: string;
}

function ChoiceGroup({
  dish,
  options,
  value,
  onChange,
}: {
  dish: BandRankFlowDish;
  options: readonly Option[];
  value: Option["value"] | undefined;
  onChange: (value: Option["value"]) => void;
}) {
  const id = useId();
  const scale = options.filter((o) => o.value !== "cant_judge");
  const cantJudge = options.find((o) => o.value === "cant_judge")!;
  const radio = (o: Option) => (
    <input
      type="radio"
      name={id}
      aria-label={o.name}
      checked={value === o.value}
      onChange={() => onChange(o.value)}
      className="sr-only"
    />
  );
  return (
    <li className="flex flex-col gap-3 rounded-card bg-surface p-4">
      <div className="flex flex-col gap-0.5">
        <h3 className="text-headline text-label">{dish.name}</h3>
        <DishMeta dish={dish} />
      </div>
      <div role="radiogroup" aria-label={dish.name} className="flex flex-col gap-2">
        <div className="grid grid-cols-5 gap-1 rounded-control bg-fill p-0.5">
          {scale.map((o) => (
            <label
              key={String(o.value)}
              className="flex min-h-touch cursor-pointer flex-col items-center justify-center rounded-control px-0.5 text-center text-footnote text-label has-checked:bg-segment-selected has-checked:font-semibold has-focus-visible:outline-2 has-focus-visible:outline-tint"
            >
              {radio(o)}
              <span aria-hidden="true">{o.label}</span>
              {o.sub && (
                <span aria-hidden="true" className="text-caption-1 text-label">
                  {o.sub}
                </span>
              )}
            </label>
          ))}
        </div>
        <label className="flex min-h-touch cursor-pointer items-center justify-end gap-2 self-end rounded-capsule px-3 text-subheadline text-tint has-checked:bg-tint-soft has-checked:font-semibold has-focus-visible:outline-2 has-focus-visible:outline-tint">
          {radio(cantJudge)}
          <span aria-hidden="true">{cantJudge.label}</span>
        </label>
      </div>
    </li>
  );
}

const BAND_OPTIONS: readonly Option[] = [
  ...BANDS.map((b) => ({ value: b.key, label: b.label, sub: bandRange(b), name: `${b.label} (${bandRange(b)})` })),
  { value: "cant_judge", label: CANT_JUDGE, sub: null, name: CANT_JUDGE },
];
const TEMPERATURE_OPTIONS: readonly Option[] = [
  ...SERVING_TEMPERATURES.map((t) => ({ value: t.value, label: t.label, sub: null, name: t.label })),
  { value: "cant_judge", label: CANT_JUDGE, sub: null, name: CANT_JUDGE },
];

function OrderBand({
  band,
  dishes,
  onMove,
}: {
  band: BandKey;
  dishes: readonly BandRankFlowDish[];
  onMove: (dishId: string, direction: "up" | "down") => void;
}) {
  const b = BAND_BY_KEY.get(band)!;
  return (
    <ListSection header={`${b.label} (${bandRange(b)})`} footer="Most at the top, least at the bottom.">
      {dishes.map((d, i) => (
        <ListRow
          key={d.dishId}
          leading={<span className="text-body text-label-secondary">{i + 1}</span>}
          title={<span data-dish>{d.name}</span>}
          trailing={
            <span className="flex gap-2">
              {(["up", "down"] as const).map((dir) => (
                <Button
                  key={dir}
                  data-move={`${d.dishId}:${dir}`}
                  variant="circle"
                  aria-label={`Move ${d.name} ${dir}`}
                  disabled={dir === "up" ? i === 0 : i === dishes.length - 1}
                  onClick={() => onMove(d.dishId, dir)}
                >
                  <Icon name="chevron.right" className={dir === "up" ? "-rotate-90" : "rotate-90"} />
                </Button>
              ))}
            </span>
          }
        />
      ))}
    </ListSection>
  );
}

function SureAndNote({
  sure,
  onSure,
  note,
  onNote,
}: {
  sure: SureLevel | null;
  onSure: (s: SureLevel) => void;
  note: string;
  onNote: (n: string) => void;
}) {
  const noteId = useId();
  return (
    <>
      <ListSection header="How sure are you?" selectionGroup="radio">
        {SURE_LEVELS.map((s) => (
          <ListRow
            key={s.value}
            title={s.label}
            selection={{ kind: "radio", checked: sure === s.value, onCheckedChange: () => onSure(s.value) }}
          />
        ))}
      </ListSection>
      <section className="flex flex-col gap-1.5">
        <label htmlFor={noteId} className="px-4 text-footnote text-label-secondary">
          Note (optional)
        </label>
        <textarea
          id={noteId}
          rows={3}
          maxLength={NOTE_MAX_LENGTH}
          value={note}
          onChange={(e) => onNote(e.target.value)}
          placeholder="Anything the bands miss, like a numbing tingle"
          className="w-full rounded-card bg-surface p-4 text-body text-label outline-none placeholder:text-label-secondary"
        />
      </section>
    </>
  );
}

function DimensionScreen({
  state,
  saving,
  failed,
  onSave,
}: {
  state: Extract<BandRankFlowState, { status: "dimension" }>;
  saving: boolean;
  failed: boolean;
  onSave: (answer: DimensionAnswer) => void;
}) {
  const isTemperature = state.dimension === SERVING_TEMPERATURE_KEY;
  const rubric = ANNOTATION_DIMENSIONS.find((d) => d.key === state.dimension);
  const ids = state.dishes.map((d) => d.dishId);
  const byId = new Map(state.dishes.map((d) => [d.dishId, d]));

  const [bands, dispatch] = useReducer(bandRankReducer, undefined, emptyBandRank);
  const [categories, setCategories] = useState<Record<string, number | "cant_judge">>({});
  const [step, setStep] = useState<"bands" | "order">("bands");
  const [sure, setSure] = useState<SureLevel | null>(null);
  const [note, setNote] = useState("");
  const [focus, setFocus] = useState<string | null>(null);
  const screenRef = useRef<HTMLDivElement>(null);

  // After a move, the focus stays on the button that was pressed (its row may have moved in the DOM).
  useEffect(() => {
    if (!focus) return;
    for (const el of screenRef.current?.querySelectorAll<HTMLButtonElement>("[data-move]") ?? []) {
      if (el.dataset.move === focus) el.focus();
    }
  }, [focus, bands]);

  const placed = isTemperature ? ids.every((id) => categories[id] !== undefined) : isPlaced(bands, ids);
  const toOrder = isTemperature ? [] : bandsToOrder(bands);
  const judged = isTemperature
    ? ids.some((id) => typeof categories[id] === "number")
    : toBandAnswers(bands).length > 0;
  const lastStep = step === "order" || toOrder.length === 0;
  const canSave = placed && (!judged || sure !== null);

  function save() {
    const answers: DimensionAnswer["answers"] = isTemperature
      ? ids.flatMap((id) => (typeof categories[id] === "number" ? [{ dishId: id, category: categories[id] as number }] : []))
      : toBandAnswers(bands).map((a) => ({ ...a }));
    onSave({
      dimension: state.dimension,
      answers,
      sure: judged ? sure : null,
      note: judged && note.trim() ? note.trim() : null,
    });
  }

  const anchorAt = (band: BandKey) =>
    rubric ? [rubric.low, rubric.high].filter((a) => bandOfScore(a.score) === band).map((a) => a.example) : [];

  return (
    <div ref={screenRef} className="flex flex-1 flex-col gap-6 pt-4 pb-4">
      <Progress index={state.index} total={state.total} />
      <header className="flex flex-col gap-2">
        <h1 className="text-title-1 text-label">{rubric?.label ?? "Serving temperature"}</h1>
        <p className="text-body text-label">{rubric?.definition ?? "How the dish is usually served."}</p>
      </header>

      {step === "bands" ? (
        <>
          {!isTemperature && (
            <ListSection header="Bands">
              {BANDS.map((b) => (
                <ListRow
                  key={b.key}
                  title={b.label}
                  subtitle={anchorAt(b.key).map((ex) => `For example: ${ex}`).join(" · ") || undefined}
                  trailing={{ value: bandRange(b) }}
                />
              ))}
            </ListSection>
          )}
          <section className="flex flex-col gap-3">
            <h2 className="text-title-3 text-label">
              {isTemperature ? "How is each dish usually served?" : "Put each dish in a band"}
            </h2>
            {/* The rating rule for ambiguous dishes (owner decision 2026-12-21; protocol §3). */}
            <div role="note" aria-label="How to rate" className="flex flex-col gap-1 text-subheadline text-label-secondary">
              <p>
                Rate the version you would typically get, eaten the usual way. Sides served on the plate count at their
                usual amount; seasoning added at the table counts at a normal amount.
              </p>
              <p>
                {`If a dish has several common versions, rate the most common one. Unsure? Pick a lower How sure at the end, or Can't judge if you can't tell at all.`}
              </p>
            </div>
            <ul className="flex flex-col gap-3">
              {state.dishes.map((d) =>
                isTemperature ? (
                  <ChoiceGroup
                    key={d.dishId}
                    dish={d}
                    options={TEMPERATURE_OPTIONS}
                    value={categories[d.dishId]}
                    onChange={(v) => setCategories((prev) => ({ ...prev, [d.dishId]: v as number | "cant_judge" }))}
                  />
                ) : (
                  <ChoiceGroup
                    key={d.dishId}
                    dish={d}
                    options={BAND_OPTIONS}
                    value={bands.choice[d.dishId]}
                    onChange={(v) => dispatch({ type: "place", dishId: d.dishId, choice: v as BandChoice })}
                  />
                ),
              )}
            </ul>
          </section>
        </>
      ) : (
        <section className="flex flex-col gap-4">
          <h2 className="text-title-3 text-label">Put them in order</h2>
          <p className="text-subheadline text-label-secondary">
            Inside each band, put the dish with the most at the top. Two dishes can&apos;t share a place.
          </p>
          {toOrder.map((band) => (
            <OrderBand
              key={band}
              band={band}
              dishes={bands.order[band].map((id) => byId.get(id)!)}
              onMove={(dishId, direction) => {
                setFocus(`${dishId}:${direction}`);
                dispatch({ type: "move", dishId, direction });
              }}
            />
          ))}
        </section>
      )}

      {lastStep && judged && <SureAndNote sure={sure} onSure={setSure} note={note} onNote={setNote} />}

      <section className="flex flex-col gap-2" aria-live="polite">
        <p className="text-footnote text-label-secondary">
          {`${ids.filter((id) => (isTemperature ? categories[id] : bands.choice[id]) !== undefined).length} of ${ids.length} dishes placed`}
        </p>
        <Failed failed={failed} />
        {lastStep ? (
          <Button block disabled={saving || !canSave} onClick={save}>
            Save and continue
          </Button>
        ) : (
          <Button
            block
            disabled={!placed}
            onClick={() => {
              setStep("order");
              window.scrollTo?.({ top: 0 });
            }}
          >
            Next
          </Button>
        )}
        {step === "order" && (
          <Button variant="plain" disabled={saving} onClick={() => setStep("bands")}>
            Back to bands
          </Button>
        )}
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ the flow

export function BandRankFlow({
  initial,
  saveEaten,
  saveDimension,
}: {
  initial: BandRankFlowState;
  saveEaten: SaveEaten;
  saveDimension: SaveDimension;
}) {
  const [state, setState] = useState<BandRankFlowState>(initial);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  async function run(call: () => Promise<SaveResult>) {
    setSaving(true);
    setFailed(false);
    try {
      const result = await call();
      if (result.ok) {
        setState(result.state);
        window.scrollTo?.({ top: 0 });
      } else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  if (state.status === "done") {
    return (
      <div className="flex flex-1 flex-col justify-center">
        <ContentUnavailable
          icon="checkmark"
          title="Thank you!"
          message={
            state.eaten > 0
              ? "That's every taste and texture. Your answers are saved, and you can close this page."
              : "You have eaten none of these dishes, so there is nothing to ask. Thank you for joining."
          }
        />
      </div>
    );
  }
  if (state.status === "eaten") {
    return (
      <EatenScreen
        dishes={state.dishes}
        saving={saving}
        failed={failed}
        onSave={(notEaten) => run(() => saveEaten(notEaten))}
      />
    );
  }
  // A new dimension gets a fresh screen (key), so no answer carries over from the previous one.
  return (
    <DimensionScreen
      key={state.dimension}
      state={state}
      saving={saving}
      failed={failed}
      onSave={(answer) => run(() => saveDimension(answer))}
    />
  );
}
