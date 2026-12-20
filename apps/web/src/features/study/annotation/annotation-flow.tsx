"use client";

import { useId, useState } from "react";

import { Button, ContentUnavailable, PlaceMark } from "../../../ui";
import {
  ANNOTATION_DIMENSIONS,
  NOTE_MAX_LENGTH,
  SERVING_TEMPERATURES,
  SURE_LEVELS,
  type AnnotationDimension,
  type SureLevel,
} from "./rubric";

/**
 * Annotation mode of the study (issue #95, feature 11, AC-11-34). One dish per page: the shared English name, the
 * variant, the place (AC-06-12) and a neutral one-line description, then a 0-10 slider per dimension with its
 * definition and two anchor foods, serving temperature as 5 choices, "How sure are you?" 1-3 and an optional note.
 * A slider the rater leaves alone (or resets with "Can't judge") is not sent. "I haven't eaten this" skips the dish.
 * The server decides which dish comes next, in the rater's own order, so a reload resumes at the same dish
 * (src/server/study/annotation.ts). Catalog (LLM) values never reach this screen.
 */

export interface AnnotationFlowDish {
  readonly dishId: string;
  readonly name: string;
  readonly variantLabel: string | null;
  readonly place: { readonly iso2: string; readonly displayName: string; readonly flag: string | null } | null;
  readonly description: string;
}

/** The server's AnnotationState (src/server/study/annotation.ts) without the onboarding case. */
export type AnnotationFlowState =
  | { readonly status: "annotating"; readonly position: number; readonly total: number; readonly dish: AnnotationFlowDish }
  | { readonly status: "done"; readonly total: number };

export type AnnotationAnswer =
  | { dishId: string; eaten: false }
  | {
      dishId: string;
      eaten: true;
      values: Record<string, number>;
      servingTemperature: number | null;
      sure: SureLevel;
      note: string | null;
    };

export type SaveAnnotation = (
  answer: AnnotationAnswer,
) => Promise<{ ok: true; state: AnnotationFlowState } | { ok: false }>;

export const SAVE_FAILED = "We couldn't save your answers. Try again.";

/** Where an unset slider's thumb rests; it is not a value until the rater moves or taps it. */
const UNSET_POSITION = 5;

function Scale({
  dimension,
  value,
  onChange,
}: {
  dimension: AnnotationDimension;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
}) {
  const id = useId();
  const set = value !== undefined;
  const pick = (raw: string) => onChange(Number(raw));
  return (
    <div role="group" aria-labelledby={`${id}-label`} className="flex flex-col gap-1 rounded-card bg-surface p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h3 id={`${id}-label`} className="text-headline text-label">
          {dimension.label}
        </h3>
        <span aria-hidden="true" className={`text-headline ${set ? "text-tint" : "text-label-secondary"}`}>
          {set ? value : "Not rated"}
        </span>
      </div>
      <p className="text-footnote text-label-secondary">{dimension.definition}</p>
      <input
        type="range"
        min={0}
        max={10}
        step={1}
        aria-labelledby={`${id}-label`}
        aria-valuetext={set ? String(value) : "Not rated"}
        value={set ? value : UNSET_POSITION}
        onChange={(e) => pick(e.target.value)}
        onClick={(e) => pick(e.currentTarget.value)}
        className={`h-touch w-full accent-tint ${set ? "" : "opacity-40"}`}
      />
      <div className="flex justify-between gap-4 text-footnote text-label-secondary">
        <span>{`${dimension.low.score}: ${dimension.low.example}`}</span>
        <span className="text-right">{`${dimension.high.score}: ${dimension.high.example}`}</span>
      </div>
      {set && (
        <div className="flex justify-end">
          <Button variant="plain" onClick={() => onChange(undefined)}>
            Can&apos;t judge
          </Button>
        </div>
      )}
    </div>
  );
}

function Choices<T extends number>({
  label,
  name,
  options,
  value,
  onChange,
}: {
  label: string;
  name: string;
  options: readonly { value: T; label: string }[];
  value: T | null;
  onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-col rounded-card bg-surface px-4">
      {options.map((o) => (
        <label
          key={o.value}
          className="flex min-h-touch items-center justify-between gap-2 border-separator text-body text-label not-last:border-b-(length:--spacing-hairline)"
        >
          <span>{o.label}</span>
          <input
            type="radio"
            name={name}
            checked={value === o.value}
            onChange={() => onChange(o.value)}
            className="size-icon accent-tint"
          />
        </label>
      ))}
    </div>
  );
}

function DishForm({
  state,
  saving,
  failed,
  onSave,
}: {
  state: Extract<AnnotationFlowState, { status: "annotating" }>;
  saving: boolean;
  failed: boolean;
  onSave: (answer: AnnotationAnswer) => void;
}) {
  const { dish, position, total } = state;
  const [values, setValues] = useState<Record<string, number>>({});
  const [temperature, setTemperature] = useState<number | null>(null);
  const [sure, setSure] = useState<SureLevel | null>(null);
  const [note, setNote] = useState("");
  const noteId = useId();
  const percent = (position / total) * 100;

  function setValue(key: string, value: number | undefined) {
    setValues((prev) => {
      const next = { ...prev };
      if (value === undefined) delete next[key];
      else next[key] = value;
      return next;
    });
  }

  return (
    <div className="flex flex-1 flex-col gap-6 pt-4 pb-4">
      <header className="flex flex-col gap-2">
        <p className="text-subheadline text-label-secondary">{`${position} of ${total}`}</p>
        <div
          role="progressbar"
          aria-label={`Dish ${position} of ${total}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="h-track w-full overflow-hidden rounded-capsule bg-fill"
        >
          <div
            className="h-full rounded-capsule bg-tint transition-[width] duration-(--duration-fast)"
            style={{ width: `${percent}%` }}
          />
        </div>
      </header>

      <article className="flex flex-col gap-2 rounded-card bg-surface p-4">
        <h1 className="text-title-1 text-label">{dish.name}</h1>
        {dish.variantLabel && <p className="text-body text-label-secondary">{dish.variantLabel}</p>}
        {dish.place && (
          <p className="flex items-center gap-1.5 text-subheadline text-label-secondary">
            <PlaceMark flag={dish.place.flag} />
            <span>{dish.place.displayName}</span>
          </p>
        )}
        <p className="text-body text-label">{dish.description}</p>
      </article>

      <section className="flex flex-col gap-3">
        <h2 className="text-title-3 text-label">Rate the dish as it is usually served</h2>
        <p className="text-subheadline text-label-secondary">
          0 means none at all, 10 means as strong as any dish could be. Leave a scale alone if you can&apos;t judge it.
        </p>
        {ANNOTATION_DIMENSIONS.map((d) => (
          <Scale key={d.key} dimension={d} value={values[d.key]} onChange={(v) => setValue(d.key, v)} />
        ))}
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-headline text-label">Serving temperature</h2>
        <Choices
          label="Serving temperature"
          name="serving-temperature"
          options={SERVING_TEMPERATURES}
          value={temperature}
          onChange={setTemperature}
        />
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-headline text-label">How sure are you?</h2>
        <Choices label="How sure are you?" name="sure" options={SURE_LEVELS} value={sure} onChange={setSure} />
      </section>

      <section className="flex flex-col gap-2">
        <label htmlFor={noteId} className="text-headline text-label">
          Note (optional)
        </label>
        <textarea
          id={noteId}
          rows={3}
          maxLength={NOTE_MAX_LENGTH}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Anything the scales miss, like a numbing tingle"
          className="w-full rounded-card bg-surface p-4 text-body text-label outline-none placeholder:text-label-secondary"
        />
      </section>

      <section className="flex flex-col gap-2" aria-live="polite">
        {failed && (
          <p role="alert" className="text-footnote text-destructive">
            {SAVE_FAILED}
          </p>
        )}
        <Button
          block
          disabled={saving || sure === null}
          onClick={() =>
            sure !== null &&
            onSave({
              dishId: dish.dishId,
              eaten: true,
              values,
              servingTemperature: temperature,
              sure,
              note: note.trim() ? note.trim() : null,
            })
          }
        >
          Save and continue
        </Button>
        <Button variant="plain" disabled={saving} onClick={() => onSave({ dishId: dish.dishId, eaten: false })}>
          I haven&apos;t eaten this
        </Button>
      </section>
    </div>
  );
}

export function AnnotationFlow({ initial, save }: { initial: AnnotationFlowState; save: SaveAnnotation }) {
  const [state, setState] = useState<AnnotationFlowState>(initial);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  async function answer(a: AnnotationAnswer) {
    setSaving(true);
    setFailed(false);
    try {
      const result = await save(a);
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
            state.total > 0
              ? "That's every dish. Your answers are saved, and you can close this page."
              : "We have no dishes to ask you about under your food rules. Thank you for joining."
          }
        />
      </div>
    );
  }

  // A new dish gets a fresh form (key), so no answer carries over from the previous one.
  return <DishForm key={state.dish.dishId} state={state} saving={saving} failed={failed} onSave={answer} />;
}
