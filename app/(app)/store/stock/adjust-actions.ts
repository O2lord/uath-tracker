"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/server/auth/session";
import { adjustStock } from "@/server/services/stock-adjust.service";
import { toFormError } from "@/server/actions/form-result";
import type { FormState } from "@/components/forms/form-state";

export async function adjustStockAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const session = await requirePermission("count_stock");
  const text = (key: string) => String(formData.get(key) ?? "").trim();
  try {
    await adjustStock(
      {
        batchId: text("batchId"),
        locationId: text("locationId") || undefined,
        change: Number(text("change") || 0),
        piecesChange: Number(text("piecesChange") || 0),
        reason: text("reason"),
      },
      session,
    );
  } catch (err) {
    return toFormError(err);
  }
  revalidatePath("/store/stock");
  revalidatePath("/outlet/stock");
  revalidatePath("/lab/stock");
  return { message: "Stock adjusted" };
}
