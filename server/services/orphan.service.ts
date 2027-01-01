import "server-only";
import { and, desc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import type { RegisterPatientInput } from "../../types/issue";
import type { DbOrTx } from "../audit/events";
import { db } from "../db/client";
import {
  collectionRegisterEntries,
  investigationImports,
  issueRegisterEntries,
  linkCorrections,
  links,
  testCatalog,
  units,
} from "../db/schema";
import { ValidationError } from "../domain/errors";
import type { Actor } from "../domain/types";
import { clearImportPatient, describeReferences, recordIssue } from "./register.service";

// Orphan issues: matching a wrong investigation number to one the same patient really has.

export interface MatchCandidate {
  ref: string;
  testName: string | null;
  raisedAt: Date | null;
  /** It is for the same test the item was issued for. */
  sameTest: boolean;
}

const same = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a && b && a.trim().toUpperCase() === b.trim().toUpperCase());

/** The words of a test's name, so spacing and punctuation cannot stop a match. */
const words = (value: string | null | undefined) => (value ?? "").toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);

/** For each link, every recorded investigation of its patient, those for the test that was issued first. */
export async function listMatchCandidates(
  linkIds: string[],
  conn: DbOrTx = db(),
): Promise<Map<string, MatchCandidate[]>> {
  const result = new Map<string, MatchCandidate[]>();
  if (linkIds.length === 0) return result;

  const issued = await conn
    .select({ id: links.id, idx: links.patientHospitalNoIdx, testCode: links.testCode })
    .from(links)
    .where(inArray(links.id, linkIds));
  const patients = [...new Set(issued.map((l) => l.idx).filter((v): v is string => Boolean(v)))];
  if (patients.length === 0) return result;

  const imports = await conn
    .select({
      idx: investigationImports.patientHospitalNoIdx,
      ref: investigationImports.investigationRef,
      testCode: investigationImports.testCode,
      testName: investigationImports.testName,
      raisedAt: investigationImports.raisedAt,
    })
    .from(investigationImports)
    .where(inArray(investigationImports.patientHospitalNoIdx, patients));
  const catalog = await conn.select({ code: testCatalog.code, name: testCatalog.name }).from(testCatalog);

  for (const link of issued) {
    const testName = catalog.find((c) => same(c.code, link.testCode))?.name;
    const all = imports
      .filter((i) => i.idx === link.idx)
      .map((i) => ({
        ref: i.ref,
        testName: i.testName ?? i.testCode,
        raisedAt: i.raisedAt,
        sameTest:
          same(i.testCode, link.testCode) ||
          words(i.testName).includes(link.testCode?.trim().toUpperCase() ?? "") ||
          (words(testName).length > 0 && words(i.testName).join(" ") === words(testName).join(" ")),
      }))
      .sort((a, b) => Number(b.sameTest) - Number(a.sameTest) || (b.raisedAt?.getTime() ?? 0) - (a.raisedAt?.getTime() ?? 0));
    result.set(link.id, all);
  }
  return result;
}

export interface KnownPatient {
  name: string;
  sex: string;
  ageText: string;
  phone: string;
  source: "portal" | "earlier issue";
}

/**
 * For each link, its patient's details if the tracker already holds them: from an investigation opened on the portal,
 * else from the patient's latest Issue register entry.
 */
export async function listKnownPatients(linkIds: string[], conn: DbOrTx = db()): Promise<Map<string, KnownPatient>> {
  const result = new Map<string, KnownPatient>();
  if (linkIds.length === 0) return result;
  const issued = await conn
    .select({ id: links.id, idx: links.patientHospitalNoIdx })
    .from(links)
    .where(inArray(links.id, linkIds));
  const patients = [...new Set(issued.map((l) => l.idx).filter((v): v is string => Boolean(v)))];
  if (patients.length === 0) return result;

  const fromPortal = await conn
    .select({
      idx: investigationImports.patientHospitalNoIdx,
      name: investigationImports.patientName,
      sex: investigationImports.patientSex,
      ageText: investigationImports.patientAgeText,
      phone: investigationImports.patientPhone,
    })
    .from(investigationImports)
    .where(and(inArray(investigationImports.patientHospitalNoIdx, patients), isNotNull(investigationImports.patientName)))
    .orderBy(desc(investigationImports.portalSyncedAt));
  const fromRegister = await conn
    .select({
      idx: links.patientHospitalNoIdx,
      name: issueRegisterEntries.patientName,
      sex: issueRegisterEntries.sex,
      ageText: issueRegisterEntries.ageText,
      phone: issueRegisterEntries.patientPhone,
    })
    .from(issueRegisterEntries)
    .innerJoin(links, eq(links.issueEventId, issueRegisterEntries.issueEventId))
    .where(inArray(links.patientHospitalNoIdx, patients))
    .orderBy(desc(issueRegisterEntries.issuedAt));

  for (const link of issued) {
    const portal = fromPortal.find((p) => p.idx === link.idx);
    const found = portal ?? fromRegister.find((p) => p.idx === link.idx);
    if (!found?.name) continue;
    result.set(link.id, {
      name: found.name,
      sex: found.sex ?? "",
      ageText: found.ageText ?? "",
      phone: found.phone ?? "",
      source: portal ? "portal" : "earlier issue",
    });
  }
  return result;
}

/** The orphan rows whose correction would reach a bottle that has no Issue register entry. */
export async function listMissingRegister(linkIds: string[], conn: DbOrTx = db()): Promise<Set<string>> {
  if (linkIds.length === 0) return new Set();
  const rows = await conn.execute<{ id: string }>(sql`
    select distinct o.id
    from consumables.links o
    join consumables.links b
      on b.reference_type = o.reference_type and b.reference_ref = o.reference_ref
      and b.patient_hospital_no_idx = o.patient_hospital_no_idx and b.unit_id is not null
    left join consumables.issue_register_entries r on r.issue_event_id = b.issue_event_id
    where o.id in (${sql.join(linkIds.map((id) => sql`${id}::uuid`), sql`, `)}) and r.id is null
  `);
  return new Set(Array.from(rows).map((r) => r.id));
}

/** Swaps the number inside a register's "HBA1C IXS1055" entry. */
const swapRef = (entries: readonly string[], oldRef: string, newRef: string) =>
  entries.map((entry) => {
    const parts = entry.split(" ");
    if (parts[parts.length - 1]?.toUpperCase() !== oldRef.toUpperCase()) return entry;
    return [...parts.slice(0, -1), newRef].join(" ");
  });

/**
 * Moves an issue (the bottle and the items issued to the same patient under the same wrong number) to the chosen
 * investigation, in the links and in both registers. A bottle with no Issue register entry gets one, from the
 * patient details given. The events ledger is append-only and keeps the original.
 */
export async function correctInvestigationRef(
  args: { linkId: string; newRef: string; patient?: RegisterPatientInput; locationIds?: string[] },
  actor: Actor,
  conn: DbOrTx = db(),
): Promise<{ oldRef: string; newRef: string; corrected: number }> {
  return conn.transaction(async (tx) => {
    const orphan = await tx.execute<{ id: string }>(
      sql`select link_id as id from consumables.v_orphan_issues where link_id = ${args.linkId}::uuid`,
    );
    const [link] = await tx.select().from(links).where(eq(links.id, args.linkId));
    if (!link || orphan.length === 0) throw new ValidationError("This issue is no longer on the orphan list");
    if (args.locationIds && !args.locationIds.includes(link.locationId)) {
      throw new ValidationError("This issue belongs to a location you cannot work on");
    }
    const candidates = (await listMatchCandidates([link.id], tx)).get(link.id) ?? [];
    if (!candidates.some((c) => c.ref === args.newRef) || !link.patientHospitalNoIdx) {
      throw new ValidationError("That investigation is not recorded for this patient");
    }

    const oldRef = link.referenceRef;
    const affected = await tx
      .select()
      .from(links)
      .where(
        and(
          eq(links.referenceType, "INVESTIGATION"),
          eq(links.referenceRef, oldRef),
          eq(links.patientHospitalNoIdx, link.patientHospitalNoIdx),
          args.locationIds ? inArray(links.locationId, args.locationIds) : undefined,
        ),
      );
    const unitIds = [...new Set(affected.map((l) => l.unitId).filter((v): v is string => Boolean(v)))];

    // A bottle cannot hold the same investigation twice.
    if (unitIds.length) {
      const clash = await tx
        .select({ unitId: links.unitId })
        .from(links)
        .where(
          and(
            inArray(links.unitId, unitIds),
            isNotNull(links.unitId),
            eq(links.referenceType, "INVESTIGATION"),
            eq(links.referenceRef, args.newRef),
          ),
        );
      if (clash.length) throw new ValidationError(`The bottle is already issued for ${args.newRef}`);
    }

    await tx
      .update(links)
      .set({ referenceRef: args.newRef })
      .where(inArray(links.id, affected.map((l) => l.id)));
    await tx.insert(linkCorrections).values(
      affected.map((l) => ({ linkId: l.id, oldRef, newRef: args.newRef, correctedBy: actor.userId })),
    );

    // The registers are copies made at issue and collection, so they are checked and brought up to date too.
    for (const bottle of affected) {
      const unitId = bottle.unitId;
      if (!unitId) continue;
      const references = await tx
        .select({ ref: links.referenceRef, testCode: links.testCode })
        .from(links)
        .where(and(eq(links.issueEventId, bottle.issueEventId), eq(links.referenceType, "INVESTIGATION")));
      const described = await describeReferences(tx, references);

      const [existing] = await tx
        .select({ tests: issueRegisterEntries.tests })
        .from(issueRegisterEntries)
        .where(eq(issueRegisterEntries.issueEventId, bottle.issueEventId));
      if (existing) {
        await tx
          .update(issueRegisterEntries)
          .set({ ...described, tests: described.tests.length ? described.tests : existing.tests })
          .where(eq(issueRegisterEntries.issueEventId, bottle.issueEventId));
        await clearImportPatient(tx, { refs: references.map((r) => r.ref), hospitalNo: bottle.patientHospitalNo });
      } else {
        if (!args.patient) throw new ValidationError("Enter the patient's name, sex and age for the Issue register");
        const [unit] = await tx.select({ serial: units.serial }).from(units).where(eq(units.id, unitId));
        await recordIssue(tx, {
          unitId,
          serial: unit.serial,
          issueEventId: bottle.issueEventId,
          references,
          patientContext: bottle.patientType,
          patient: args.patient,
          hospitalNo: bottle.patientHospitalNo,
          issuedBy: bottle.issuedBy,
          locationId: bottle.locationId,
          at: bottle.createdAt,
        });
      }

      // A collection made after this issue: it names the old number, or nothing at all when there was no issue entry.
      const collected = await tx
        .select()
        .from(collectionRegisterEntries)
        .where(and(eq(collectionRegisterEntries.unitId, unitId), gte(collectionRegisterEntries.collectedAt, bottle.createdAt)));
      for (const row of collected) {
        const named = swapRef(row.testRefs, oldRef, args.newRef).some((ref, i) => ref !== row.testRefs[i]);
        const blank = !existing && row.testRefs.length === 0 && !row.patientName;
        if (!named && !blank) continue;
        await tx
          .update(collectionRegisterEntries)
          .set({
            ...described,
            tests: described.tests.length ? described.tests : row.tests,
            ...(!row.patientName && args.patient
              ? {
                  patientName: args.patient.name,
                  sex: args.patient.sex,
                  ageText: args.patient.ageText,
                  patientPhone: row.patientPhone ?? (args.patient.phone || null),
                }
              : {}),
          })
          .where(eq(collectionRegisterEntries.id, row.id));
      }
    }

    return { oldRef, newRef: args.newRef, corrected: affected.length };
  });
}
