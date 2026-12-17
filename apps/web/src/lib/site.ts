export const APP_NAME = "Flavor Hunter";

export const TAGLINE = "Taste the world. Keep a taste of home.";

/**
 * Browser tab title for a page: "Section · Flavor Hunter", or just the app
 * name when there is no section (or it is blank).
 */
export function pageTitle(section?: string): string {
  const trimmed = section?.trim();
  return trimmed ? `${trimmed} · ${APP_NAME}` : APP_NAME;
}
