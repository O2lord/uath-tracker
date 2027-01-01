// The sign-in PIN: exactly 6 letters and/or digits, and capitals and small letters count as the same.
// Pure (no "server-only" import) so scripts/bootstrap-admin.ts, the forms' schemas and the unit tests can all use it.

export const PIN_LENGTH = 6;

/** What is hashed and compared: trimmed and lower-cased, so "AB12cd" and "ab12CD" are the same PIN. */
export function normalizePin(input: string): string {
  return input.trim().toLowerCase();
}

/** True for a PIN of exactly PIN_LENGTH letters or digits (case does not matter). */
export function isValidPin(input: string): boolean {
  return /^[a-z0-9]+$/.test(normalizePin(input)) && normalizePin(input).length === PIN_LENGTH;
}
