"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/forms/form-state";
import { toFormError } from "@/server/actions/form-result";
import { requirePermission } from "@/server/auth/session";
import { updateBatchExpiry } from "@/server/services/batch-detail.service";

export async function updateExpiryAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const session = await requirePermission("count_stock");
  const text = (key: string) => String(formData.get(key) ?? "").trim();
  try {
    await updateBatchExpiry(
      { batchId: text("batchId"), locationId: text("locationId") || undefined, expiry: text("expiry"), reason: text("reason") },
      session,
    );
  } catch (err) {
    return toFormError(err);
  }
  revalidatePath("/store/stock");
  revalidatePath("/lab/stock");
  return { message: "Expiry date updated" };
}
