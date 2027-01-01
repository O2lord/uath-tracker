import { NextResponse } from "next/server";
import { apiFailure, guard } from "@/server/auth/api-guard";
import { can } from "@/server/auth/permissions";
import { reportScope } from "@/server/domain/location-access";
import { searchPatientIssues } from "@/server/services/patient-search.service";

// POST /api/ext/patient { query } -> the bottles issued to a patient, for the panel's Look up tab. A POST so the
// name or number is not written into request logs. Searching by name needs view_registers, as in the web app.

export async function POST(request: Request) {
  const auth = await guard("issue", "return", "check_labels", "view_reports");
  if (auth.error) return auth.error;

  const body = (await request.json().catch(() => null)) as { query?: unknown } | null;
  const query = typeof body?.query === "string" ? body.query.trim() : "";
  if (query.length < 3 || query.length > 100) {
    return NextResponse.json({ error: "Type at least 3 characters." }, { status: 400 });
  }
  try {
    const includeNames = can(auth.session.role, "view_registers");
    const result = await searchPatientIssues(query, { includeNames, locationIds: reportScope(auth.session) });
    return NextResponse.json({ ...result, includeNames });
  } catch (err) {
    return apiFailure(err);
  }
}
