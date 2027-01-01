"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { startTransition, useActionState } from "react";
import { ListFilter } from "@/components/ui/ListFilter";
import { inputClass, tableClass, tdClass, thClass } from "@/components/ui/styles";
import { searchPatientAction, type PatientSearchState } from "./actions";

const words = (state: string) => (state.charAt(0) + state.slice(1).toLowerCase()).replaceAll("_", " ");

export function PatientSearch({ byName }: { byName: boolean }) {
  const [{ result, error }, action, pending] = useActionState<PatientSearchState, FormData>(searchPatientAction, {});
  const label = byName ? "Hospital number or name" : "Full hospital number";

  // The filters narrow what the search found. They sit in the address (no patient details there).
  const params = useSearchParams();
  const status = params.get("status");
  const item = params.get("item");
  const from = params.get("from");
  const to = params.get("to");
  const all = result?.patients.flatMap((p) => p.issues) ?? [];
  const choices = (values: string[], name: (v: string) => string) =>
    [...new Set(values)].sort().map((value) => ({ value, label: name(value) }));
  const patients = (result?.patients ?? [])
    .map((p) => ({
      ...p,
      issues: p.issues.filter((i) => {
        const day = new Date(i.issuedAt).toLocaleDateString("en-CA"); // yyyy-mm-dd
        return (!status || i.state === status) && (!item || i.itemName === item) && (!from || day >= from) && (!to || day <= to);
      }),
    }))
    .filter((p) => p.issues.length > 0);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {/* One text box, so Enter submits. Sent by hand so the box keeps what was typed. */}
        <form
          role="search"
          className="w-full max-w-md min-w-0 flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            startTransition(() => action(data));
          }}
        >
          <input
            type="search"
            name="patient"
            aria-label={label}
            placeholder={`${label}, then Enter`}
            autoComplete="off"
            autoFocus
            required
            minLength={3}
            className={`${inputClass} w-full`}
          />
        </form>
        <ListFilter
          pairDates
          filters={[
            { param: "status", label: "Status", options: [{ value: "", label: "All statuses" }, ...choices(all.map((i) => i.state), words)] },
            { param: "item", label: "Item", options: [{ value: "", label: "All items" }, ...choices(all.map((i) => i.itemName), (v) => v)] },
            { param: "from", label: "Issued from", kind: "date" },
            { param: "to", label: "Issued to", kind: "date" },
          ]}
        />
        <div className="ml-auto">
          <div data-export-slot className="contents" />
        </div>
      </div>

      {pending ? <p className="text-sm text-muted">Searching…</p> : null}

      {error ? <p className="text-sm text-warn">{error}</p> : null}
      {result && result.patients.length === 0 ? <p className="text-sm text-muted">No bottles found for that patient.</p> : null}
      {result?.truncated ? <p className="text-sm text-muted">There may be more than is shown. Search by the full hospital number to narrow it.</p> : null}

      {result && result.patients.length > 0 && patients.length === 0 ? (
        <p className="text-sm text-muted">No bottles match the filters.</p>
      ) : null}

      {patients.map((p) => (
        <section key={p.hospitalNo ?? p.issues[0].id} className="overflow-x-auto rounded-xl border border-line bg-surface px-2 py-1">
          <h2 className="px-2.5 py-2 font-semibold">
            {[p.name, p.hospitalNo].filter(Boolean).join(" · ") || "No hospital number"}
          </h2>
          <table className={tableClass}>
            <thead>
              <tr>
                {["Serial", "Item", "Issued for", "Issued", "Issued by", "Location", "Status"].map((h) => (
                  <th key={h} className={thClass}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {p.issues.map((i) => (
                <tr key={i.id}>
                  <td className={`${tdClass} font-mono`}>
                    {i.serial ? (
                      <Link href={`/reports/bottle/${i.serial}`} className="underline">
                        {i.serial}
                      </Link>
                    ) : (
                      "-"
                    )}
                  </td>
                  <td className={tdClass}>{i.itemName}</td>
                  <td className={tdClass}>{i.references.join(", ")}</td>
                  <td className={tdClass}>{new Date(i.issuedAt).toLocaleString("en-GB")}</td>
                  <td className={tdClass}>{i.issuedBy}</td>
                  <td className={tdClass}>{i.locationName}</td>
                  <td className={tdClass}>{words(i.state)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}
