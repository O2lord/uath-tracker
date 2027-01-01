"use server";

import { can } from "@/server/auth/permissions";
import { requirePermission } from "@/server/auth/session";
import { reportScope } from "@/server/domain/location-access";
import { searchPatientIssues, type PatientSearchResult } from "@/server/services/patient-search.service";

export type PatientSearchState = { result?: PatientSearchResult; error?: string };

// A server action, not a ?query in the address, so patient names and numbers stay out of history and request logs.
export async function searchPatientAction(_prev: PatientSearchState, formData: FormData): Promise<PatientSearchState> {
  const session = await requirePermission("view_reports");
  const query = String(formData.get("patient") ?? "").trim();
  if (query.length < 3) return { error: "Type at least 3 characters." };
  try {
    const result = await searchPatientIssues(query, {
      includeNames: can(session.role, "view_registers"),
      locationIds: reportScope(session),
    });
    return { result };
  } catch (err) {
    console.error("[patient search] failed", err);
    return { error: "The search did not work. Try again." };
  }
}
