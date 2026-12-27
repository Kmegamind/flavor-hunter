"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

/**
 * Toast with Undo (DESIGN 5.11; AC-06-15 one at a time). `ToastProvider` owns a FIFO queue and shows one toast at a
 * time for `--duration-toast`; the next waits. The timer pauses while the toast is hovered or has focus and resumes
 * with the time that was left. Undo calls its callback once and closes the toast; after the toast ends, Undo is gone.
 * The toast sits in a `role="status"` polite live region that is always mounted, so screen readers announce it.
 * When an Undo callback returns a promise, the toast hides at once but holds the queue until that promise settles
 * (resolve or reject; the toast swallows the rejection), so the next toast and its Undo show only after the first Undo
 * is done, and its timer starts then (issue 252, R2-1). A callback that returns nothing releases the queue at once.
 *
 * `placement`: "tabbar" (above the tab bar, the default) or "bottom" (screens without a tab bar: safe area + 16).
 */
export const TOAST_DURATION_MS = 5000; // = --duration-toast in tokens.css (checked by toast.test.tsx)

export type ToastOptions = {
  message: string;
  /** Shows an Undo button; called at most once, only while the toast is on screen. */
  onUndo?: () => void | PromiseLike<unknown>;
  undoLabel?: string;
};

type QueuedToast = ToastOptions & { id: number };

type ToastApi = { show: (toast: ToastOptions) => number; dismiss: (id: number) => void };

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error("useToast() must be used inside a <ToastProvider>.");
  return api;
}

export function ToastProvider({
  children,
  placement = "tabbar",
  offset,
}: {
  children: ReactNode;
  placement?: "tabbar" | "bottom";
  /**
   * The height (a CSS length built from tokens) of what is fixed at the bottom of the screen above the tab bar or the
   * safe area, such as a bottom action bar: the toast sits 8 above it (DESIGN 5.11).
   */
  offset?: string;
}) {
  const [queue, setQueue] = useState<QueuedToast[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => setQueue((q) => q.filter((t) => t.id !== id)), []);
  const show = useCallback((toast: ToastOptions) => {
    const id = nextId.current++;
    setQueue((q) => [...q, { ...toast, id }]);
    return id;
  }, []);
  const api = useMemo(() => ({ show, dismiss }), [show, dismiss]);
  const current = queue[0];

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        role="status"
        aria-live="polite"
        className={`pointer-events-none fixed inset-x-0 z-40 flex justify-center px-margin ${
          placement === "tabbar"
            ? "bottom-[calc(var(--spacing-tabbar)+env(safe-area-inset-bottom)+var(--spacing)*2)]"
            : "bottom-[calc(env(safe-area-inset-bottom)+var(--spacing)*4)]"
        }`}
        style={
          offset === undefined
            ? undefined
            : {
                bottom:
                  placement === "tabbar"
                    ? `calc(var(--spacing-tabbar) + env(safe-area-inset-bottom) + ${offset} + var(--spacing) * 2)`
                    : `calc(env(safe-area-inset-bottom) + ${offset} + var(--spacing) * 2)`,
              }
        }
      >
        {current && <ToastView key={current.id} toast={current} onDone={() => dismiss(current.id)} />}
      </div>
    </ToastContext.Provider>
  );
}

function ToastView({ toast, onDone }: { toast: QueuedToast; onDone: () => void }) {
  const [paused, setPaused] = useState({ hover: false, focus: false });
  const remaining = useRef(TOAST_DURATION_MS);
  const done = useRef(false);
  const undone = useRef(false);
  const [waiting, setWaiting] = useState(false);
  const isPaused = paused.hover || paused.focus || waiting;

  const finish = useCallback(() => {
    if (done.current) return;
    done.current = true;
    onDone();
  }, [onDone]);

  useEffect(() => {
    if (isPaused) return;
    const started = Date.now();
    const timer = setTimeout(finish, remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (Date.now() - started));
    };
  }, [isPaused, finish]);

  if (waiting) return null;

  return (
    <div
      data-toast
      onMouseEnter={() => setPaused((p) => ({ ...p, hover: true }))}
      onMouseLeave={() => setPaused((p) => ({ ...p, hover: false }))}
      onFocus={() => setPaused((p) => ({ ...p, focus: true }))}
      onBlur={() => setPaused((p) => ({ ...p, focus: false }))}
      className="pointer-events-auto flex min-h-touch w-full max-w-readable items-center gap-2 rounded-card bg-toast-bg py-3 pr-2 pl-4 shadow-float transition-[opacity,translate] duration-(--duration-base) ease-(--ease-standard) starting:translate-y-2 starting:opacity-0 motion-reduce:starting:translate-y-0"
    >
      <p className="line-clamp-2 flex-1 text-subheadline text-toast-label">{toast.message}</p>
      {toast.onUndo && (
        <button
          type="button"
          onClick={() => {
            if (done.current || undone.current) return;
            undone.current = true;
            const result = toast.onUndo?.();
            if (result && typeof result.then === "function") {
              setWaiting(true);
              Promise.resolve(result).then(finish, finish);
            } else {
              finish();
            }
          }}
          className="-my-3 min-h-touch min-w-touch shrink-0 px-2 text-subheadline font-semibold text-toast-action active:opacity-70"
        >
          {toast.undoLabel ?? "Undo"}
        </button>
      )}
    </div>
  );
}
