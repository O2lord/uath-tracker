"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { FormState } from "@/components/forms/form-state";
import { can } from "@/server/auth/permissions";
import { requirePermission } from "@/server/auth/session";
import { ValidationError } from "@/server/domain/errors";
import { reportScope } from "@/server/domain/location-access";
import { correctInvestigationRef } from "@/server/services/orphan.service";
import { registerPatientSchema } from "@/types/issue";

const schema = z.object({ linkId: z.uuid(), newRef: z.string().trim().min(1).max(60) });

export async function correctInvestigationAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const session = await requirePermission("view_reports");
  if (!can(session.role, "issue")) return { error: "You need permission to issue bottles to correct this" };
  const parsed = schema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Choose an investigation" };

  // Sent only when a bottle on this row has no Issue register entry.
  let patient;
  if (formData.has("registerName")) {
    const field = (key: string) => String(formData.get(key) ?? "").trim();
    const details = registerPatientSchema.safeParse({
      name: field("registerName"),
      sex: field("registerSex"),
      ageText: field("registerAge"),
      phone: field("registerPhone") || undefined,
    });
    if (!details.success) return { error: details.error.issues[0]?.message ?? "Check the patient details" };
    patient = details.data;
  }

  try {
    const done = await correctInvestigationRef({ ...parsed.data, patient, locationIds: reportScope(session) }, session);
    revalidatePath("/reports/orphans");
    return { message: `${done.oldRef} changed to ${done.newRef}` };
  } catch (err) {
    if (err instanceof ValidationError) return { error: err.message };
    throw err;
  }
}
