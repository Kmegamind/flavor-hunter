"use client";

import { useRouter } from "next/navigation";

import { ErrorState } from "../../ui";

/** A Settings screen that could not load: the error state, with Try again re-rendering the page on the server. */
export function SettingsLoadError({ title }: { title: string }) {
  const router = useRouter();
  return <ErrorState title={title} message="Check your connection and try again." onRetry={() => router.refresh()} />;
}
