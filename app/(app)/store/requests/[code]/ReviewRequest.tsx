"use client";

import { useRef, useState, type ReactNode } from "react";
import { ActionForm, SubmitSlot } from "@/components/forms/ActionForm";
import type { FormState } from "@/components/forms/form-state";
import { Field } from "@/components/ui/Field";
import { buttonClass, ghostButtonClass, inputClass, tableClass, tdClass, thClass } from "@/components/ui/styles";
import { UnitSwitch } from "@/components/ui/UnitSwitch";
import type { CountUnit } from "@/lib/pack-size";

export interface ReviewRow {
  id: string;
  itemName: string;
  requested: number;
  /** The requested amount worded for people ("1 pack (100 pieces)"), drawn by the page. */
  requestedLabel: ReactNode;
  /** What the store can send now, worded the same way. */
  availableLabel: ReactNode;
  /** The store has less than was asked for. */
  short: boolean;
  /** Whether the approved amount may be a part (litre, mL, kg and the like). */
  decimals: boolean;
  /** Pieces in a pack when the store may approve in packs or pieces; null when the item has only one unit. */
  packSize: number | null;
  /** `requested` counts single pieces, not packs. The approved amount is sent back in the same unit. */
  storedInPieces: boolean;
}

/** The unit the Approve box starts on: the way it was asked for, so "1 pack" reopens as 1 pack. */
function startUnit(r: ReviewRow): CountUnit {
  if (!r.packSize) return r.storedInPieces ? "pieces" : "pack";
  if (!r.storedInPieces) return "pack";
  return r.requested % r.packSize === 0 ? "pack" : "pieces";
}

/** How many of the stored unit one of the typed unit is worth. */
function unitFactor(r: ReviewRow, unit: CountUnit): number {
  if (!r.packSize) return 1;
  if (r.storedInPieces) return unit === "pack" ? r.packSize : 1;
  return unit === "pack" ? 1 : 1 / r.packSize;
}

type Entry = { unit: CountUnit; text: string };

/** What the form sends for a line, in the line's own unit. Left empty stays empty, never 0 (which declines the item). */
function storedValue(r: ReviewRow, entry: Entry): string {
  return entry.text === "" ? "" : String(Number(entry.text) * unitFactor(r, entry.unit));
}

/** "2 packs", "50 pieces": a saved amount worded for the list. */
function entryLabel(r: ReviewRow, entry: Entry): string {
  const one = Number(entry.text) === 1;
  if (!r.packSize && !r.storedInPieces) return entry.text;
  return `${entry.text} ${entry.unit === "pack" ? (one ? "pack" : "packs") : one ? "piece" : "pieces"}`;
}

function startEntries(rows: ReviewRow[]): Record<string, Entry> {
  return Object.fromEntries(
    rows.map((r) => {
      const unit = startUnit(r);
      return [r.id, { unit, text: String(r.requested / unitFactor(r, unit)) }];
    }),
  );
}

interface Props {
  action: (prev: FormState, formData: FormData) => Promise<FormState>;
  requestId: string;
  code: string;
  rows: ReviewRow[];
  /** The Reject button, placed beside Approve. */
  reject: ReactNode;
}

/**
 * One line's Approve box, with a Pack/Pieces switch for items that have a pack size. What is typed stays in the chosen
 * unit; the form sends the amount in the line's own unit.
 */
function ApproveInput({ row, entry, onChange }: { row: ReviewRow; entry: Entry; onChange: (entry: Entry) => void }) {
  const factor = unitFactor(row, entry.unit);
  const stored = storedValue(row, entry);
  const notWhole = !row.decimals && stored !== "" && !Number.isInteger(Number(stored));
  const whole = !row.decimals && factor === 1;

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <input
          type="number"
          required
          inputMode={whole ? "numeric" : "decimal"}
          min={0}
          max={row.requested / factor}
          step={whole ? 1 : "any"}
          value={entry.text}
          onChange={(e) => onChange({ ...entry, text: e.target.value })}
          className={`${inputClass} w-24`}
          aria-label={`Quantity to approve for ${row.itemName}${row.packSize ? ` in ${entry.unit === "pack" ? "packs" : "pieces"}` : ""}`}
        />
        {row.packSize ? (
          <UnitSwitch
            ariaLabel={`Approve ${row.itemName} in`}
            value={entry.unit}
            onChange={(value) => {
              const unit: CountUnit = value === "pack" ? "pack" : "pieces";
              // The same amount, reworded: 1 pack becomes 100 pieces.
              const text = stored === "" ? "" : String(Number(stored) / unitFactor(row, unit));
              onChange({ unit, text });
            }}
            options={[
              { value: "pack", label: "Pack" },
              { value: "pieces", label: "Pieces" },
            ]}
          />
        ) : null}
      </div>
      {notWhole ? <p className="text-xs text-warn">This line was asked for in whole packs.</p> : null}
    </div>
  );
}

/**
 * What the store sees for a request waiting on it: the items as a plain list, with Approve and Reject under it. The list
 * approves everything as asked. "Edit" opens an Approve column so a quantity can be lowered (0 declines an item); while
 * it is open only Cancel and Save show. Save keeps the amounts on the page, and nothing is sent until Approve.
 */
export function ReviewRequest({ action, requestId, code, rows, reject }: Props) {
  const [editing, setEditing] = useState(false);
  // `saved` is what Approve sends; `entries` and `note` are what is being typed until Save keeps them.
  const [saved, setSaved] = useState(() => ({ entries: startEntries(rows), note: "" }));
  const [entries, setEntries] = useState(saved.entries);
  const [note, setNote] = useState(saved.note);
  const tableRef = useRef<HTMLDivElement>(null);
  const changed = rows.some((r) => storedValue(r, saved.entries[r.id]) !== String(r.requested));

  const startEditing = () => {
    setEntries(saved.entries);
    setNote(saved.note);
    setEditing(true);
  };

  const save = () => {
    // The browser points at the first box that is empty or above what was asked for.
    const boxes = Array.from(tableRef.current?.querySelectorAll<HTMLInputElement>('input[type="number"]') ?? []);
    if (!boxes.every((box) => box.reportValidity())) return;
    if (rows.some((r) => !r.decimals && !Number.isInteger(Number(storedValue(r, entries[r.id]))))) return;
    setSaved({ entries, note });
    setEditing(false);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-medium">Items</h2>
        {editing ? (
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => setEditing(false)} className={ghostButtonClass}>
              Cancel
            </button>
            <button type="button" onClick={save} className={buttonClass}>
              Save
            </button>
          </div>
        ) : (
          <button type="button" onClick={startEditing} className={ghostButtonClass}>
            Edit
          </button>
        )}
      </div>
      <ActionForm
        action={action}
        submitLabel="Approve and start transfer"
        resetOnSuccess={false}
        className="flex flex-col gap-3"
        extraActions={reject}
        submitSlot
      >
        <input type="hidden" name="requestId" value={requestId} />
        <input type="hidden" name="code" value={code} />
        <div
          ref={tableRef}
          className="overflow-x-auto"
          // Enter in an Approve box saves the amounts. It must never approve the request.
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement)) return;
            e.preventDefault();
            save();
          }}
        >
          <table className={tableClass}>
            <thead>
              <tr>
                <th className={thClass}>Item</th>
                <th className={thClass}>Requested</th>
                <th className={thClass}>Available</th>
                {editing || changed ? <th className={thClass}>Approve</th> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className={tdClass}>
                    {r.itemName}
                    <input type="hidden" name="lineId" value={r.id} />
                    <input type="hidden" name="quantityApproved" value={storedValue(r, saved.entries[r.id])} />
                  </td>
                  <td className={tdClass}>{r.requestedLabel}</td>
                  <td className={`${tdClass} ${r.short ? "text-bad" : ""}`}>{r.availableLabel}</td>
                  {editing ? (
                    <td className={tdClass}>
                      <ApproveInput
                        row={r}
                        entry={entries[r.id]}
                        onChange={(entry) => setEntries((all) => ({ ...all, [r.id]: entry }))}
                      />
                    </td>
                  ) : changed ? (
                    <td className={tdClass}>{entryLabel(r, saved.entries[r.id])}</td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {editing ? (
          <>
            <p className="text-xs text-zinc-500">
              Enter 0 to decline an item, or a lower number to send less. Approving creates a draft transfer for you to
              fill.
            </p>
            <Field label="Note (optional)">
              <textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} className={inputClass} />
            </Field>
          </>
        ) : (
          <>
            {saved.note ? <p className="text-sm">Note: {saved.note}</p> : null}
            {/* Sent only when written: an empty note is left out. */}
            {saved.note.trim() ? <input type="hidden" name="reviewNote" value={saved.note} /> : null}
            <div className="flex flex-wrap items-center gap-3">
              <SubmitSlot />
            </div>
          </>
        )}
      </ActionForm>
    </div>
  );
}
