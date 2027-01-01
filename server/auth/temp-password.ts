import { randomInt } from "node:crypto";
import { PIN_LENGTH } from "./pin";

// Pure (no server-only import) so it can be unit-tested.

// Capitals and digits that cannot be mistaken for each other when read out or typed from a screen:
// no 0/O, 1/I. The PIN ignores case, so small letters would add nothing.
const CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const TEMP_PIN_LENGTH = PIN_LENGTH;

/**
 * A random first PIN: 6 characters from CHARS (about 30 bits). It uses the operating system's secure random
 * source, never Math.random. It is short by design, so the sign-in's attempt limit is what protects it.
 */
export function generateTemporaryPin(length = TEMP_PIN_LENGTH): string {
  let pin = "";
  for (let i = 0; i < length; i++) pin += CHARS[randomInt(CHARS.length)]!;
  return pin;
}
