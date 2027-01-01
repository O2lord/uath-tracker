import { can } from "@/server/auth/permissions";
import { requirePermission } from "@/server/auth/session";
import { ActionForm } from "@/components/forms/ActionForm";
import { RowFormDialog } from "@/components/forms/FormDialog";
import { listKnownPatients, listMatchCandidates, listMissingRegister } from "@/server/services/orphan.service";
import { correctInvestigationAction } from "./actions";
import { reportScope } from "@/server/domain/location-access";
import { db } from "@/server/db/client";
import { getInvestigationImportStats, listOrphanIssuesPage } from "@/server/services/import.service";
import { inputClass, tableClass, tdClass, thClass } from "@/components/ui/styles";
import { Pagination } from "@/components/ui/Pagination";
import { Select } from "@/components/ui/Dropdown";
import { parsePage } from "@/lib/pagination";

export const metadata = { title: "Orphan issues" };

const PROBLEM_LABEL = {
  NOT_IN_IMPORT: "Not seen on the portal",
  MRN_MISMATCH: "Different patient",
} as const;

export default async function OrphanIssuesPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const session = await requirePermission("view_reports");
  const sp = await searchParams;
  const [stats, orphanPage] = await Promise.all([
    getInvestigationImportStats(),
    listOrphanIssuesPage(parsePage(sp.page), db(), reportScope(session)),
  ]);
  const rows = orphanPage.rows;
  const candidates = await listMatchCandidates(rows.map((r) => r.linkId));
  const mayCorrect = can(session.role, "issue");
  const missingRegister = await listMissingRegister(rows.map((r) => r.linkId));
  // Names are only fetched for someone who can act on them.
  const knownPatients = await listKnownPatients(mayCorrect ? [...missingRegister] : []);

  return (
    <div className="flex flex-col gap-6">
      <h1 className="sr-only">Orphan issues</h1>

      <section className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
        <table className={tableClass}>
          <thead>
            <tr>
              <th className={thClass}>Problem</th>
              <th className={thClass}>Investigation</th>
              <th className={thClass}>Patient on issue</th>
              <th className={thClass}>Patient in import</th>
              <th className={thClass}>Item</th>
              <th className={thClass}>Location</th>
              <th className={thClass}>Issued by</th>
              <th className={thClass}>Issued</th>
              <th className={thClass}>
                <span className="sr-only">Patient&apos;s investigations</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.linkId}>
                <td className={tdClass}>{PROBLEM_LABEL[r.problem]}</td>
                <td className={`${tdClass} font-mono`}>{r.referenceRef}</td>
                <td className={`${tdClass} font-mono`}>{r.patientHospitalNo ?? "-"}</td>
                <td className={`${tdClass} font-mono`}>{r.importedPatientHospitalNo ?? "-"}</td>
                <td className={tdClass}>
                  {r.itemName} <span className="font-mono">{r.itemRef}</span>
                  {r.clearedAt ? <span className="text-zinc-500"> (returned unused)</span> : null}
                </td>
                <td className={tdClass}>{r.locationName}</td>
                <td className={tdClass}>{r.issuedByName}</td>
                <td className={tdClass}>{r.issuedAt.toLocaleString("en-GB")}</td>
                <td className={tdClass}>
                  {!candidates.get(r.linkId)?.length ? (
                    <span className="text-zinc-500">None recorded</span>
                  ) : (
                    <RowFormDialog icon="eye" buttonLabel={`View investigations for ${r.referenceRef}`} title={`Patient's investigations: ${r.referenceRef}`}>
                    <p className="mb-4 text-sm text-zinc-500">
                      <span className="font-mono">{r.patientHospitalNo ?? "-"}</span> · {r.itemName} <span className="font-mono">{r.itemRef}</span>
                    </p>
                    <ActionForm
                      action={correctInvestigationAction}
                      submitLabel="Use this"
                      submitSlot={!mayCorrect}
                      confirm={`Change ${r.referenceRef} to the chosen investigation on everything issued to this patient under ${r.referenceRef}?`}
                    >
                      <input type="hidden" name="linkId" value={r.linkId} />
                      {candidates.get(r.linkId)?.map((c) => (
                        <label key={c.ref} className="flex items-center gap-2 text-sm">
                          {mayCorrect ? (
                            <input type="radio" name="newRef" value={c.ref} required defaultChecked={c.sameTest && candidates.get(r.linkId)?.filter((o) => o.sameTest).length === 1} />
                          ) : null}
                          <span>
                            <span className="font-mono">{c.ref}</span>
                            {c.testName ? ` ${c.testName}` : ""}
                            {c.raisedAt ? <span className="text-zinc-500"> {c.raisedAt.toLocaleDateString("en-GB")}</span> : null}
                          </span>
                          {c.sameTest ? (
                            <span className="rounded-full bg-brand-soft px-2 py-0.5 text-xs font-medium">Likely: same test as issued</span>
                          ) : null}
                        </label>
                      ))}
                      {mayCorrect && missingRegister.has(r.linkId) ? (
                        <div className="flex flex-col gap-2 text-sm">
                          <p className="text-zinc-500">
                            {knownPatients.has(r.linkId)
                              ? `Not on the Issue register. Filled from the ${knownPatients.get(r.linkId)?.source}; check before using.`
                              : "Not on the Issue register, and no details are saved for this patient. Open the investigation on the portal with the extension, or type them."}
                          </p>
                          <input name="registerName" defaultValue={knownPatients.get(r.linkId)?.name} required maxLength={160} autoComplete="off" placeholder="Patient name" aria-label="Patient name" className={inputClass} />
                          <Select
                            name="registerSex"
                            ariaLabel="Sex"
                            placeholder="Sex"
                            searchable={false}
                            defaultValue={knownPatients.get(r.linkId)?.sex.toLowerCase() ?? ""}
                            options={[
                              { value: "male", label: "Male" },
                              { value: "female", label: "Female" },
                            ]}
                          />
                          <input name="registerAge" defaultValue={knownPatients.get(r.linkId)?.ageText} required maxLength={30} autoComplete="off" placeholder="Age, e.g. 10 years" aria-label="Age" className={inputClass} />
                          <input name="registerPhone" defaultValue={knownPatients.get(r.linkId)?.phone} maxLength={30} autoComplete="off" inputMode="tel" placeholder="Phone (optional)" aria-label="Phone" className={inputClass} />
                        </div>
                      ) : null}
                    </ActionForm>
                    </RowFormDialog>
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td className={tdClass} colSpan={9}>
                  {stats.total === 0 ? "Nothing to show." : "Every investigation issue matches an investigation recorded from the portal."}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
        <Pagination info={orphanPage} pathname="/reports/orphans" noun="issues" />
      </section>
    </div>
  );
}
