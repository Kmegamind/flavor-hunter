"use client";

import { useState, type ReactNode } from "react";

import {
  Button,
  ContentUnavailable,
  ErrorState,
  Icon,
  ListRow,
  ListSection,
  PlaceholderCard,
  SegmentedControl,
  Sheet,
  ToastProvider,
  useToast,
  type SheetDetent,
} from "@/ui";

/** The /dev/ui page body: each UI kit component with sample content. Sample words follow DESIGN section 9. */
export function UiKitDemo() {
  return (
    <ToastProvider placement="bottom">
      <main className="mx-auto flex w-full max-w-readable flex-col gap-8 px-margin pt-[calc(env(safe-area-inset-top)+var(--spacing)*4)] pb-24">
        <h1 className="text-large-title text-label">UI kit</h1>
        <ButtonsDemo />
        <SegmentedDemo />
        <ListDemo />
        <SheetDemo />
        <ToastDemo />
        <StatesDemo />
      </main>
    </ToastProvider>
  );
}

function Demo({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <h2 className="text-title-3 text-label">{title}</h2>
      {children}
    </section>
  );
}

function ButtonsDemo() {
  return (
    <Demo title="Buttons">
      <Button block>Eat this</Button>
      <Button variant="bordered" block>
        Show me more
      </Button>
      <Button block disabled>
        Saving
      </Button>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="bordered-small">Swap for something</Button>
        <Button variant="plain">See all</Button>
        <Button variant="destructive">Remove</Button>
        <Button variant="circle" aria-label="Add">
          <Icon name="plus" />
        </Button>
      </div>
    </Demo>
  );
}

function SegmentedDemo() {
  const [where, setWhere] = useState("cook");
  return (
    <Demo title="Segmented control">
      <SegmentedControl
        label="Where to eat"
        segments={[
          { value: "cook", label: "Cook at home" },
          { value: "out", label: "Eat out", marker: true },
        ]}
        value={where}
        onChange={setWhere}
      />
      <p className="text-footnote text-label-secondary">
        Selected: <span data-testid="segment-value">{where}</span>
      </p>
    </Demo>
  );
}

const RULES = ["Vegetarian", "Halal", "No peanuts"] as const;
const HEAT = ["Mild", "Medium", "Hot"] as const;

function ListDemo() {
  const [rules, setRules] = useState<string[]>(["Halal"]);
  const [heat, setHeat] = useState<string>("Medium");
  return (
    <Demo title="Grouped list">
      <ListSection header="My rules" footer="We never show a dish that breaks one of your rules.">
        {RULES.map((rule) => (
          <ListRow
            key={rule}
            title={rule}
            selection={{
              kind: "checkbox",
              checked: rules.includes(rule),
              onCheckedChange: (on) => setRules((r) => (on ? [...r, rule] : r.filter((x) => x !== rule))),
            }}
          />
        ))}
      </ListSection>
      <ListSection header="Heat" selectionGroup="radio">
        {HEAT.map((level) => (
          <ListRow
            key={level}
            title={level}
            selection={{ kind: "radio", checked: heat === level, onCheckedChange: () => setHeat(level) }}
          />
        ))}
      </ListSection>
      <ListSection header="Passport" headerStyle="prominent" headerAction={<Button variant="plain">See all</Button>}>
        <ListRow title="Home region" trailing={{ value: "Sichuan" }} />
        <ListRow title="Mapo tofu" subtitle="Silky tofu in a numbing, spicy sauce" leading={<Icon name="fork.knife" />} trailing="chevron" href="#list" />
        <ListRow title="Start over" onClick={() => {}} trailing={<Icon name="chevron.right" className="size-3.5 text-label-secondary" />} />
      </ListSection>
    </Demo>
  );
}

function SheetDemo() {
  const [open, setOpen] = useState<SheetDetent | null>(null);
  return (
    <Demo title="Sheet">
      <div className="flex flex-wrap gap-3">
        <Button variant="bordered-small" onClick={() => setOpen("medium")}>
          Open medium sheet
        </Button>
        <Button variant="bordered-small" onClick={() => setOpen("large")}>
          Open large sheet
        </Button>
      </div>
      <Sheet open={open !== null} onClose={() => setOpen(null)} title="Why not this one?" detent={open ?? "medium"} done>
        <div className="flex flex-col gap-3">
          <p className="text-body text-label">Tell us what put you off, and we will steer away from it.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="bordered-small">Too spicy</Button>
            <Button variant="bordered-small">Too heavy</Button>
            <Button variant="bordered-small">Not today</Button>
          </div>
        </div>
      </Sheet>
    </Demo>
  );
}

function ToastDemo() {
  const toast = useToast();
  const [undone, setUndone] = useState(0);
  return (
    <Demo title="Toast">
      <div className="flex flex-wrap gap-3">
        <Button
          variant="bordered-small"
          onClick={() => toast.show({ message: "Removed Mapo tofu from Loved", onUndo: () => setUndone((n) => n + 1) })}
        >
          Show toast with Undo
        </Button>
        <Button
          variant="bordered-small"
          onClick={() => {
            toast.show({ message: "Stamped! Sichuan, China" });
            toast.show({ message: "Copied" });
          }}
        >
          Queue two toasts
        </Button>
      </div>
      <p className="text-footnote text-label-secondary">
        Undone: <span data-testid="undo-count">{undone}</span>
      </p>
    </Demo>
  );
}

function StatesDemo() {
  const [retries, setRetries] = useState(0);
  return (
    <Demo title="Placeholder, empty and error">
      <PlaceholderCard />
      <div className="rounded-card bg-surface">
        <ContentUnavailable title="No picks right now" message="Try a different hunger level, or check back later." />
      </div>
      <div className="rounded-card bg-surface">
        <ErrorState onRetry={() => setRetries((n) => n + 1)} />
      </div>
      <p className="text-footnote text-label-secondary">
        Tries: <span data-testid="retry-count">{retries}</span>
      </p>
    </Demo>
  );
}
