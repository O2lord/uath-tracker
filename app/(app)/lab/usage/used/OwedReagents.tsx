"use client";

import { useActionState, useRef, useState, type ReactNode } from "react";
import { buttonClass, inputClass, tabClass, tabListClass } from "@/components/ui/styles";
import { formatQuantity, roundQuantity } from "@/lib/units";
import type { OwedReagent } from "@/server/services/reagent.service";
import { settleOwedAction } from "./owed-actions";

/** Tabs inside Used for test, like Return: what was recorded, and reagents still to be taken off stock. */
export function UsedTabs({ owed, recorded, initialTab }: { owed: OwedReagent[]; recorded: ReactNode; initialTab: "recorded" | "owed" }) {
  const [tab, setTab] = useState(initialTab);
  const tabs = [
    ["recorded", "Recorded"],
    ["owed", `Not yet deducted (${new Set(owed.map((o) => o.resultId)).size})`],
  ] as const;

  return (
    <div className="flex flex-col gap-3">
      <div role="tablist" aria-label="Usage" className={tabListClass}>
        {tabs.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)} className={tabClass(tab === key)}>
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel">{tab === "owed" ? <OwedList owed={owed} /> : recorded}</div>
    </div>
  );
}

/** One line per saved test, showing only its name. The eye opens its invoice and reagents in a pop-up. */
function OwedList({ owed }: { owed: OwedReagent[] }) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const [state, settle] = useActionState(settleOwedAction, {});
  const dialog = useRef<HTMLDialogElement>(null);

  if (owed.length === 0) {
    return <p className="rounded-xl border border-line bg-surface p-4 text-sm">Nothing is waiting to be deducted.</p>;
  }

  const results = new Map<string, OwedReagent[]>();
  for (const o of owed) results.set(o.resultId, [...(results.get(o.resultId) ?? []), o]);
  const shown = viewing ? results.get(viewing) : undefined;

  // Rows already settled drop out of the selection.
  const selected = owed.filter((o) => ticked.has(o.id));
  const set = (lines: OwedReagent[], on: boolean) => {
    const next = new Set(ticked);
    for (const l of lines) {
      if (on) next.add(l.id);
      else next.delete(l.id);
    }
    setTicked(next);
    setConfirming(false);
  };
  const allOf = (lines: OwedReagent[]) => lines.every((l) => ticked.has(l.id));
  // Amounts in different units cannot be added together, so each unit gets its own sum ("3 mL + 2 g").
  const total = (lines: OwedReagent[], amount: (o: OwedReagent) => number) => {
    const sums = new Map<string, number>();
    for (const l of lines) sums.set(l.unit, roundQuantity((sums.get(l.unit) ?? 0) + amount(l)));
    return [...sums].map(([unit, sum]) => `${formatQuantity(sum)} ${unit}`).join(" + ");
  };
  // The totals alone can hide this: plenty of one reagent does not make up for none of another.
  const short = shown?.filter((o) => o.onHand < o.quantity).map((o) => o.name) ?? [];

  return (
    <form action={settle} className="rounded-xl border border-line bg-surface p-3 text-sm">
      {selected.map((o) => (
        <input key={o.id} type="hidden" name="ids" value={o.id} />
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
        <label className="flex items-center gap-2 font-medium">
          <input type="checkbox" checked={allOf(owed)} onChange={(e) => set(owed, e.target.checked)} />
          Select all
        </label>
        <div className="flex flex-wrap items-center gap-3">
          {confirming && selected.length > 0 ? (
            <button type="submit" name="how" value="DISMISS" className="underline">
              Yes, a stock count already covers these
            </button>
          ) : (
            <button type="button" disabled={selected.length === 0} onClick={() => setConfirming(true)} className="underline disabled:opacity-50">
              Dismiss selected
            </button>
          )}
          <button type="submit" name="how" value="DEDUCT" disabled={!selected.some((o) => o.onHand > 0)} className={buttonClass}>
            Deduct selected
          </button>
        </div>
      </div>

      {state.error ? <p role="alert" className="pt-2 font-medium text-red-700">{state.error}</p> : null}
      <label className="flex flex-col gap-1 py-2">
        <span className="text-muted">Opening a new labelled bottle? Scan its label here before Deduct selected.</span>
        <input
          name="containerCodes"
          autoComplete="off"
          spellCheck={false}
          placeholder="Bottle labels, separated by spaces"
          // A scanner ends with Enter: add a space for the next label instead of submitting.
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            e.currentTarget.value = `${e.currentTarget.value.trim()} `;
          }}
          className={`${inputClass} font-mono`}
        />
      </label>

      {[...results.entries()].map(([resultId, lines]) => {
        const invoice = lines[0].invoiceNumber ?? "Control";
        return (
          <div key={resultId} className="flex items-center gap-3 border-b border-line py-3 last:border-b-0">
            <label className="flex min-w-0 flex-1 items-center gap-2">
              <input type="checkbox" checked={allOf(lines)} onChange={(e) => set(lines, e.target.checked)} />
              <span className="font-medium">{lines[0].testName}</span>
            </label>
            <button
              type="button"
              onClick={() => {
                setViewing(resultId);
                dialog.current?.showModal();
              }}
              aria-haspopup="dialog"
              aria-label={`Details of ${lines[0].testName} ${invoice}`}
              title="Details"
              className="rounded p-1 text-muted"
            >
              <svg aria-hidden viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </button>
          </div>
        );
      })}

      <dialog
        ref={dialog}
        aria-label="Test details"
        onClose={() => setViewing(null)}
        onClick={(e) => {
          // A click on the dimmed area outside the box closes it.
          if (e.target === dialog.current) dialog.current?.close();
        }}
        className="m-auto w-[min(92vw,44rem)] rounded-2xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-black/40"
      >
        {shown ? (
          <div className="max-h-[85vh] overflow-y-auto p-4 text-sm">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-semibold">{shown[0].testName}</h2>
              <button type="button" onClick={() => dialog.current?.close()} className="underline">
                Close
              </button>
            </div>
            <table className="mt-3 w-full text-left">
              <thead>
                <tr className="border-b border-line text-muted">
                  <th scope="col" className="py-2 pr-4 font-medium">Date</th>
                  <th scope="col" className="py-2 pr-4 font-medium">Invoice no.</th>
                  <th scope="col" className="py-2 font-medium">Reagents</th>
                </tr>
              </thead>
              <tbody>
                <tr className="align-top">
                  <td className="whitespace-nowrap py-2 pr-4">{shown[0].usedOn}</td>
                  <td className="whitespace-nowrap py-2 pr-4">{shown[0].invoiceNumber ?? "Control"}</td>
                  <td className="py-2">{shown.map((o) => `${o.name} ${formatQuantity(o.quantity)} ${o.unit}`).join(", ")}</td>
                </tr>
              </tbody>
            </table>
            <dl className="mt-1 grid grid-cols-[1fr_auto] gap-y-1 border-t border-line pt-3">
              <dt>Total needed</dt>
              <dd className="text-right font-medium tabular-nums">{total(shown, (o) => o.quantity)}</dd>
              <dt>Total available</dt>
              <dd className="text-right font-medium tabular-nums">{total(shown, (o) => o.onHand)}</dd>
            </dl>
            {short.length > 0 ? <p className="mt-2 text-muted">Not enough in stock: {short.join(", ")}</p> : null}
          </div>
        ) : null}
      </dialog>
    </form>
  );
}
