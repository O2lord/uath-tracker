"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/server/auth/session";
import { labelShelfBottles } from "@/server/services/bottle.service";
import { toFormError } from "@/server/actions/form-result";
import type { FormState } from "@/components/forms/form-state";

/** Makes labels for bottles already on the shelf. The new PK codes come back in `serials`, for printing. */
export async function labelShelfBottlesAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const session = await requirePermission("count_stock");
  const text = (key: string) => String(formData.get(key) ?? "").trim();
  let serials: string[];
  try {
    serials = await labelShelfBottles(
      {
        batchId: text("batchId"),
        locationId: text("locationId") || undefined,
        sealed: Number(text("sealed") || 0),
        // "40 65" or "40, 65": one number for each opened bottle. Anything else becomes NaN and is refused.
        opened: text("opened").split(/[\s,;]+/).filter(Boolean).map(Number),
      },
      session,
    );
  } catch (err) {
    return toFormError(err);
  }
  revalidatePath("/store/stock");
  revalidatePath("/outlet/stock");
  revalidatePath("/lab/stock");
  // No `message`: that would close the pop-up, and the print link is shown inside it.
  return { serials };
}
