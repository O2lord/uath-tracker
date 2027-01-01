import "server-only";
import { desc, eq, inArray, or } from "drizzle-orm";
import type { DbOrTx } from "../audit/events";
import { db } from "../db/client";
import { batches, issueRegisterEntries, itemTypes, links, locations, units, users } from "../db/schema";
import { mrnBlindIndex } from "../security/field-crypto";
import { rowMatches, searchTerms } from "@/lib/register-search";

// "Which bottles were issued to this patient?" A full hospital number is found through its blind index. Names (and
// part of a number) can only be matched against the Issue register, decrypted here: names are stored nowhere else.

const REGISTER_CAP = 5000;
const LINK_CAP = 300;

export interface PatientIssue {
  id: string;
  serial: string | null;
  itemName: string;
  references: string[];
  issuedAt: Date;
  issuedBy: string;
  locationName: string;
  state: string;
}

export interface PatientResult {
  hospitalNo: string | null;
  name: string | null;
  issues: PatientIssue[];
}

export interface PatientSearchResult {
  patients: PatientResult[];
  /** True when there may be more than is shown. */
  truncated: boolean;
}

export async function searchPatientIssues(
  query: string,
  /** `includeNames`: the caller may see the registers, so may search and be shown names. */
  options: { includeNames: boolean; locationIds?: string[] },
  conn: DbOrTx = db(),
): Promise<PatientSearchResult> {
  const terms = searchTerms(query);
  const indexes = new Set<string>([mrnBlindIndex(query)]);
  const eventIds = new Set<string>();
  const names = new Map<string, string>(); // issue event id -> name
  let truncated = false;

  if (options.includeNames) {
    const register = await conn
      .select({
        eventId: issueRegisterEntries.issueEventId,
        name: issueRegisterEntries.patientName,
        hospitalNo: issueRegisterEntries.patientHospitalNo,
      })
      .from(issueRegisterEntries)
      .orderBy(desc(issueRegisterEntries.issuedAt))
      .limit(REGISTER_CAP);
    truncated = register.length === REGISTER_CAP;
    for (const r of register) {
      names.set(r.eventId, r.name);
      if (!rowMatches([r.name, r.hospitalNo], terms)) continue;
      eventIds.add(r.eventId);
      if (r.hospitalNo) indexes.add(mrnBlindIndex(r.hospitalNo));
    }
    // A register row can lack the number while the issue itself has it: take it from there, to find their other bottles.
    if (eventIds.size > 0) {
      const matched = await conn
        .select({ idx: links.patientHospitalNoIdx })
        .from(links)
        .where(inArray(links.issueEventId, [...eventIds]));
      for (const m of matched) if (m.idx) indexes.add(m.idx);
    }
  }

  const rows = await conn
    .select({
      id: links.id,
      eventId: links.issueEventId,
      hospitalNo: links.patientHospitalNo,
      reference: links.referenceRef,
      clearedAt: links.clearedAt,
      issuedAt: links.createdAt,
      serial: units.serial,
      state: units.state,
      itemName: itemTypes.name,
      issuedBy: users.name,
      locationName: locations.name,
      locationId: links.locationId,
    })
    .from(links)
    .leftJoin(units, eq(units.id, links.unitId))
    .innerJoin(batches, eq(batches.id, links.batchId))
    .innerJoin(itemTypes, eq(itemTypes.id, batches.itemTypeId))
    .innerJoin(users, eq(users.id, links.issuedBy))
    .innerJoin(locations, eq(locations.id, links.locationId))
    .where(
      or(
        inArray(links.patientHospitalNoIdx, [...indexes]),
        eventIds.size > 0 ? inArray(links.issueEventId, [...eventIds]) : undefined,
      ),
    )
    .orderBy(desc(links.createdAt))
    .limit(LINK_CAP);
  if (rows.length === LINK_CAP) truncated = true;

  const scope = options.locationIds;
  const patients = new Map<string, PatientResult>();
  const issues = new Map<string, PatientIssue>(); // one line per bottle issued, however many tests it covers
  for (const r of rows) {
    if (scope && !scope.includes(r.locationId)) continue;
    const key = r.hospitalNo ?? r.eventId;
    let patient = patients.get(key);
    if (!patient) patients.set(key, (patient = { hospitalNo: r.hospitalNo, name: null, issues: [] }));
    patient.name ??= names.get(r.eventId) ?? null;

    const issueKey = `${r.eventId}:${r.serial ?? r.id}`;
    const existing = issues.get(issueKey);
    if (existing) {
      existing.references.push(r.reference);
      continue;
    }
    const issue: PatientIssue = {
      id: r.id,
      serial: r.serial,
      itemName: r.itemName,
      references: [r.reference],
      issuedAt: r.issuedAt,
      issuedBy: r.issuedBy,
      locationName: r.locationName,
      state: r.clearedAt ? "Returned unused" : (r.state ?? "Issued"),
    };
    issues.set(issueKey, issue);
    patient.issues.push(issue);
  }

  return { patients: [...patients.values()], truncated };
}
