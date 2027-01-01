"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/forms/form-state";
import { toFormError } from "@/server/actions/form-result";
import { requireAnyPermission } from "@/server/auth/session";
import { setReorderLevelAt } from "@/server/services/reorder-level.service";

export async function setReorderLevelAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const session = await requireAnyPermission("count_stock", "manage_par_levels");
  const text = (key: string) => String(formData.get(key) ?? "").trim();
  const level = text("level");
  try {
    await setReorderLevelAt(
      { itemTypeId: text("itemTypeId"), locationId: text("locationId") || undefined, level: level === "" ? null : Number(level) },
      session,
    );
  } catch (err) {
    return toFormError(err);
  }
  revalidatePath("/store/stock", "layout");
  revalidatePath("/lab/stock", "layout");
  revalidatePath("/dashboard");
  return { message: "Reorder level saved" };
}
