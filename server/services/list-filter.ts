import "server-only";
import { gte, lt, type AnyColumn } from "drizzle-orm";
import { mrnBlindIndexOrNull } from "../security/field-crypto";
import { isValidMrn, normalizeMrn } from "../../lib/reference-formats";

// The search box and the From and To dates on a list page's action bar.

export interface ListPageFilter {
  search?: string;
  /** Days as YYYY-MM-DD, both included. */
  from?: string;
  to?: string;
}

export const isDay = (value: string | undefined): value is string => /^\d{4}-\d{2}-\d{2}$/.test(value ?? "");

/** Conditions that keep a timestamp within the chosen days, counted in Nigerian time. */
export function dayRange(column: AnyColumn, { from, to }: ListPageFilter) {
  const conditions = [];
  if (isDay(from)) conditions.push(gte(column, new Date(`${from}T00:00:00+01:00`)));
  if (isDay(to)) conditions.push(lt(column, new Date(new Date(`${to}T00:00:00+01:00`).getTime() + 86_400_000)));
  return conditions;
}

/** A "contains" pattern for ilike, with the wildcard characters in what was typed taken literally. */
export function containsPattern(search: string | undefined): string | null {
  const q = search?.trim();
  return q ? `%${q.replace(/[\\%_]/g, "\\$&")}%` : null;
}

/** Hospital numbers are stored encrypted, so only a whole one can be matched, through this blind index. */
export function searchedMrnIndex(search: string | undefined): string | null {
  const q = search?.trim();
  if (!q) return null;
  const mrn = normalizeMrn(/^\d+$/.test(q) ? `UATH/PT/${q}` : q);
  return isValidMrn(mrn) ? mrnBlindIndexOrNull(mrn) : null;
}
