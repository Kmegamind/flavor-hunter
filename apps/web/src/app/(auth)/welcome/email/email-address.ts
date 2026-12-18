const MAX_LENGTH = 254;
// local@domain.tld: no spaces, one @, a dot-separated domain with non-empty labels and a final label of 2+ letters.
const EMAIL = /^[^\s@]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}$/;

/**
 * Trims the address and lower-cases the domain, or returns null when it is not a plausible email address
 * (AC-09-02 inline error). Used both in the browser and in the server action, so a bypassed form still fails.
 */
export function normalizeEmail(input: string): string | null {
  const value = input.trim();
  if (!value || value.length > MAX_LENGTH || !EMAIL.test(value)) return null;
  const at = value.lastIndexOf("@");
  return `${value.slice(0, at)}@${value.slice(at + 1).toLowerCase()}`;
}
