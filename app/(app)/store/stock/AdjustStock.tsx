"use client";

import { ActionForm } from "@/components/forms/ActionForm";
import { RowFormDialog } from "@/components/forms/FormDialog";
import { Field } from "@/components/ui/Field";
import { inputClass } from "@/components/ui/styles";
import { isPackUnit } from "@/lib/pack-size";
import { acceptsDecimals, formatQuantity } from "@/lib/units";
import { adjustStockAction } from "./adjust-actions";

/** The pen button on a bulk stock line: add to or remove from that batch, with a reason. */
export function AdjustStock({
  locationId,
  row,
}: {
  locationId: string;
  row: { batchId: string; batchCode: string; itemName: string; unit: string; packSize: number; onHand: number; loose: number };
}) {
  const takesPieces = row.loose !== 0 || (isPackUnit(row.unit) && row.packSize > 1);
  const decimals = acceptsDecimals(row.unit);
  return (
    <RowFormDialog buttonLabel={`Adjust stock of ${row.itemName} ${row.batchCode}`} title="Adjust stock">
      <p className="mb-4 text-sm text-muted">Enter a positive number to add or a negative number to remove.</p>
      <dl className="mb-4 grid grid-cols-2 gap-3 text-sm">
        <div className="col-span-2">
          <dt className="text-muted">Item</dt>
          <dd className="font-semibold">{row.itemName}</dd>
        </div>
        <div>
          <dt className="text-muted">Batch</dt>
          <dd className="font-mono font-semibold">{row.batchCode}</dd>
        </div>
        <div>
          <dt className="text-muted">On the shelf ({row.unit})</dt>
          <dd className="font-semibold">
            {formatQuantity(row.onHand)}
            {takesPieces ? `, plus ${formatQuantity(row.loose)} loose pieces` : ""}
          </dd>
        </div>
      </dl>
      <ActionForm action={adjustStockAction} submitLabel="Adjust stock" resetOnSuccess={false} className="flex flex-col gap-4">
        <input type="hidden" name="batchId" value={row.batchId} />
        <input type="hidden" name="locationId" value={locationId} />
        <Field label={`Quantity change (${row.unit})`}>
          <input name="change" type="number" step={decimals ? "any" : 1} placeholder="e.g. -5 or 10" className={inputClass} />
        </Field>
        {takesPieces ? (
          <Field label="Loose pieces change">
            <input name="piecesChange" type="number" step="any" placeholder="e.g. -5 or 10" className={inputClass} />
          </Field>
        ) : null}
        <Field label="Reason">
          <textarea name="reason" rows={3} required minLength={3} maxLength={500} placeholder="Reason for adjustment" className={inputClass} />
        </Field>
      </ActionForm>
    </RowFormDialog>
  );
}
