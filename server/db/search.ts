import "server-only";
import { ilike } from "drizzle-orm";
import type { DbOrTx } from "../audit/events";
import { locations } from "./schema";

/** "Contains what was typed", with % and _ matched as ordinary characters. Undefined when nothing was typed. */
export function likePattern(text: string | undefined): string | undefined {
  const trimmed = text?.trim();
  return trimmed ? `%${trimmed.replace(/[\\%_]/g, "\\$&")}%` : undefined;
}

/** A sub-query of the locations whose name matches, for searching records by where they are from or to. */
export function locationsNamed(conn: DbOrTx, like: string) {
  return conn.select({ id: locations.id }).from(locations).where(ilike(locations.name, like));
}
