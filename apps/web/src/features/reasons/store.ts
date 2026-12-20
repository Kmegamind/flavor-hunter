"use client";

import { useCallback, useSyncExternalStore } from "react";

import { templateReason } from "../../engine/templates/why-this";
import type { TodayPickView } from "../../server/today/picks";
import { useToast } from "../../ui";

import { reasonsApi } from "./api";

/**
 * The reasons on screen, per dish (issue #83). Every card asks for its dish here; the requests made in one render
 * go out as one POST /api/reasons (AC-08-10: the six picks in one call). The answer is kept for the page's life, so
 * a card that re-mounts (segment switch, swap back) does not ask again. "Report this reason" marks a text hidden
 * here at once (AC-08-14), so the card shows its template (or nothing) without waiting for the server.
 */

export const REPORTED_TOAST = "Thanks. We've hidden it.";
const FAILED_TOAST = "Couldn't save. Try again.";
const BATCH = 6;

export interface ReasonEntry {
  readonly status: "loading" | "done";
  /** The template from the answer, for a card built without reason facts. */
  readonly template: string | null;
  readonly ai: string | null;
  /** Texts the user reported for this dish. */
  readonly hidden: readonly string[];
}

let entries = new Map<string, ReasonEntry>();
let pending: string[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

const EMPTY: ReasonEntry = { status: "done", template: null, ai: null, hidden: [] };

function set(dishId: string, change: Partial<ReasonEntry>) {
  const before = entries.get(dishId) ?? { ...EMPTY, status: "loading" as const };
  entries = new Map(entries).set(dishId, { ...before, ...change });
  for (const l of listeners) l();
}

/** Tests only: forget every answer. */
export function resetReasons() {
  entries = new Map();
  pending = [];
  if (timer) clearTimeout(timer);
  timer = null;
}

async function flush() {
  const ids = pending;
  pending = [];
  timer = null;
  for (let i = 0; i < ids.length; i += BATCH) {
    const chunk = ids.slice(i, i + BATCH);
    let answers: Awaited<ReturnType<typeof reasonsApi.fetch>> = [];
    try {
      answers = await reasonsApi.fetch(chunk);
    } catch {
      // The templates stay (AC-08-03); nothing to tell the user.
    }
    const byId = new Map(answers.map((a) => [a.dishId, a]));
    for (const id of chunk) {
      const a = byId.get(id);
      set(id, { status: "done", template: a?.template ?? null, ai: a?.ai ?? null });
    }
  }
}

/** Ask for a dish's reason; requests made before the next tick share one call. */
export function requestReason(dishId: string) {
  if (entries.has(dishId)) return;
  set(dishId, { status: "loading" });
  pending.push(dishId);
  timer ??= setTimeout(() => void flush(), 0);
}

/** Ask for the reasons of every pick on the board, shown or not (both segments): one call for the six (AC-08-10). */
export function requestReasons(dishIds: readonly string[]) {
  for (const id of dishIds) requestReason(id);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useReasonEntry(dishId: string): ReasonEntry | undefined {
  return useSyncExternalStore(
    subscribe,
    () => entries.get(dishId),
    () => undefined,
  );
}

/** The template a card shows at once: from the pick's facts, else from the answer. */
export function cardTemplate(pick: TodayPickView, place: string, entry: ReasonEntry | undefined): string | null {
  return pick.reasonFacts ? templateReason(pick.reasonFacts, place) : (entry?.template ?? null);
}

/** What the card shows now: the AI reason unless reported, else the template unless reported, else nothing. */
export function shownReason(template: string | null, entry: ReasonEntry | undefined): string | null {
  const hidden = new Set(entry?.hidden ?? []);
  if (entry?.ai && !hidden.has(entry.ai)) return entry.ai;
  if (template && !hidden.has(template)) return template;
  return null;
}

function hide(dishId: string, text: string, on: boolean) {
  const hidden = entries.get(dishId)?.hidden ?? [];
  set(dishId, { hidden: on ? [...hidden, text] : hidden.filter((t) => t !== text) });
}

/** "Report this reason" for one card (AC-08-14): hide at once, store it, thank the user; undo the hide on failure. */
export function useReportReason(pick: TodayPickView, place: string): () => void {
  const toast = useToast();
  const entry = useReasonEntry(pick.dish.dishId);
  return useCallback(() => {
    const dishId = pick.dish.dishId;
    const text = shownReason(cardTemplate(pick, place, entry), entry);
    if (!text) return;
    hide(dishId, text, true);
    const thanks = toast.show({ message: REPORTED_TOAST });
    reasonsApi.report(dishId, text).catch(() => {
      hide(dishId, text, false);
      toast.dismiss(thanks);
      toast.show({ message: FAILED_TOAST });
    });
  }, [pick, place, entry, toast]);
}
