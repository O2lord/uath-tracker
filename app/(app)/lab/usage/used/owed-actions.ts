"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/server/auth/session";
import { settleOwedReagents } from "@/server/services/reagent.service";
import { DomainError } from "@/server/domain/errors";
import { lagosDay } from "@/lib/day-code";

/** Deducts or dismisses the ticked shortfalls at the location the person is working at. */
export async function settleOwedAction(_prev: { error?: string }, formData: FormData): Promise<{ error?: string }> {
  const session = await requirePermission("record_usage");
  const ids = formData.getAll("ids").map(String);
  const how = formData.get("how") === "DISMISS" ? "DISMISS" : "DEDUCT";
  const containerCodes = String(formData.get("containerCodes") ?? "").split(/[\s,]+/).filter(Boolean);
  if (!session.workLocationId || ids.length === 0) return {};
  try {
    await settleOwedReagents({ ids, locationId: session.workLocationId, how, containerCodes, userId: session.userId, day: lagosDay(new Date()) });
  } catch (err) {
    if (err instanceof DomainError) return { error: err.message };
    throw err;
  }
  revalidatePath("/lab/usage/used");
  return {};
}
