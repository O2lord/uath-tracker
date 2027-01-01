/** True only when the server clearly reports a different build. Errors and blanks never prompt. */
export function isNewVersion(running: string | undefined, served: unknown): boolean {
  return Boolean(running) && typeof served === "string" && served !== "" && served !== running;
}
