"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/server/auth/session";
import { openContainer } from "@/server/services/reagent.service";
import { DomainError } from "@/server/domain/errors";
import { lagosDay } from "@/lib/day-code";

/** Opens the scanned bottle at the location the person is working at. */
export async function openBottleAction(_prev: { error?: string; message?: string }, formData: FormData): Promise<{ error?: string; message?: string }> {
  const session = await requirePermission("record_usage");
  const code = String(formData.get("code") ?? "").trim();
  if (!session.workLocationId) return { error: "Choose where you are working first" };
  if (!code) return { error: "Scan the label on the bottle" };
  let opened: Awaited<ReturnType<typeof openContainer>>;
  try {
    opened = await openContainer({ code, locationId: session.workLocationId, userId: session.userId, day: lagosDay(new Date()) });
  } catch (err) {
    if (err instanceof DomainError) return { error: err.message };
    throw err;
  }
  revalidatePath("/lab/usage/used");
  revalidatePath("/lab/conversion");
  return { message: `Opened ${opened.name} (${opened.code}), ${opened.holds}` };
}
