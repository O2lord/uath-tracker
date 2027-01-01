"use client";

import { useRef, useState, type ReactNode } from "react";
import { tableClass, tdClass, thClass } from "@/components/ui/styles";
import { formatQuantity } from "@/lib/units";
import type { ResultUsage } from "@/server/services/reagent.service";

/** One line under Recorded: a hand entry, or a test result that took reagents off stock (which has `details`). */
export interface RecordedRow {
  key: string;
  /** When it was entered, to order the two kinds together. */
  at: number;
  usedOn: string | null;
  /** The test's name on a test result; null on a hand entry. */
  test: string | null;
  /** The item on a hand entry; null on a test result, whose reagents are under the eye. */
  item: string | null;
  quantity: ReactNode;
  section: string | null;
  enteredByName: string;
  details?: ResultUsage;
  /** On a hand entry with parts that were not patient tests: each part, shown under the eye. */
  breakdown?: { id: string; text: string }[];
}

function EyeIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

/** A test's reagents on one line: the first name and how many more. The eye lists them all. */
function ReagentNames({ names }: { names: string[] }) {
  const [first, ...rest] = names;
  if (!first) return "-";
  if (rest.length === 0) return first;
  return (
    <>
      {first}
      <span className="text-muted"> + {rest.length} more</span>
      {/* Not on screen, but the export reads it, so a downloaded file keeps every name. */}
      <span className="hidden">({rest.join(", ")})</span>
    </>
  );
}

/** Everything recorded here, in one table. The eye shows what a test result deducted, or the parts of a hand entry. */
export function RecordedList({ rows, empty }: { rows: RecordedRow[]; empty: string }) {
  const [shown, setShown] = useState<ResultUsage | null>(null);
  const [parts, setParts] = useState<RecordedRow | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  return (
    <>
      <table className={tableClass}>
        <thead>
          <tr>
            <th className={thClass}>Used on</th>
            <th className={thClass}>For</th>
            <th className={thClass}>Item</th>
            <th className={thClass}>Quantity</th>
            <th className={thClass}>Entered by</th>
            <th className={thClass}>
              <span className="sr-only">Details</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ details, ...r }) => (
            <tr key={r.key}>
              {/* One line per entry: the parts of a quantity are under the eye. */}
              <td className={tdClass}>{r.usedOn ?? "-"}</td>
              {/* The test on a test result, or the test or section picked on a hand entry. */}
              <td className={tdClass}>{r.test ?? r.section ?? "-"}</td>
              <td className={`${tdClass} whitespace-nowrap`}>{r.item ?? <ReagentNames names={details?.reagents.map((x) => x.name) ?? []} />}</td>
              <td className={tdClass}>{r.quantity}</td>
              <td className={tdClass}>{r.enteredByName}</td>
              <td className={`${tdClass} text-right`}>
                {details ? (
                  <button
                    type="button"
                    onClick={() => {
                      setShown(details);
                      dialog.current?.showModal();
                    }}
                    aria-haspopup="dialog"
                    aria-label={`Details of ${details.testName} ${details.invoiceNumber ?? "Control"}`}
                    title="Details"
                    className="rounded p-1 text-muted"
                  >
                    <EyeIcon />
                  </button>
                ) : r.breakdown ? (
                  <button
                    type="button"
                    onClick={() => {
                      setParts(r);
                      dialog.current?.showModal();
                    }}
                    aria-haspopup="dialog"
                    aria-label={`Details of ${r.item} used on ${r.usedOn ?? "-"}`}
                    title="Details"
                    className="rounded p-1 text-muted"
                  >
                    <EyeIcon />
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
          {rows.length === 0 ? (
            <tr>
              <td className={tdClass} colSpan={6}>
                {empty}
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>

      <dialog
        ref={dialog}
        aria-label="Usage details"
        onClose={() => {
          setShown(null);
          setParts(null);
        }}
        onClick={(e) => {
          // A click on the dimmed area outside the box closes it.
          if (e.target === dialog.current) dialog.current?.close();
        }}
        className="m-auto w-[min(92vw,44rem)] rounded-2xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-black/40"
      >
        {shown ? (
          <div className="max-h-[85vh] overflow-y-auto p-4 text-sm">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-semibold">{shown.testName}</h2>
              <button type="button" onClick={() => dialog.current?.close()} className="underline">
                Close
              </button>
            </div>
            <table className="mt-3 w-full text-left">
              <thead>
                <tr className="border-b border-line text-muted">
                  <th scope="col" className="py-2 pr-4 font-medium">Date</th>
                  <th scope="col" className="py-2 pr-4 font-medium">Invoice no.</th>
                  <th scope="col" className="py-2 font-medium">Reagents deducted</th>
                </tr>
              </thead>
              <tbody>
                <tr className="align-top">
                  <td className="whitespace-nowrap py-2 pr-4">{shown.usedOn}</td>
                  <td className="whitespace-nowrap py-2 pr-4">{shown.invoiceNumber ?? "Control"}</td>
                  <td className="py-2">{shown.reagents.map((x) => `${x.name} ${formatQuantity(x.quantity)} ${x.unit}`).join(", ")}</td>
                </tr>
              </tbody>
            </table>
          </div>
        ) : null}
        {parts ? (
          <div className="max-h-[85vh] overflow-y-auto p-4 text-sm">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-semibold">{parts.item}</h2>
              <button type="button" onClick={() => dialog.current?.close()} className="underline">
                Close
              </button>
            </div>
            <p className="mt-1 text-muted">
              {[parts.usedOn, parts.section, parts.enteredByName].filter(Boolean).join(" · ")}
            </p>
            <ul className="mt-3 divide-y divide-line">
              {parts.breakdown?.map((p) => (
                <li key={p.id} className="py-2">
                  {p.text}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </dialog>
    </>
  );
}
