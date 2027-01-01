"use client";

import { useState } from "react";
import { ActionForm } from "@/components/forms/ActionForm";
import { RowFormDialog } from "@/components/forms/FormDialog";
import type { FormState } from "@/components/forms/form-state";
import { SmartPrint } from "@/components/labels/SmartPrint";
import { Field } from "@/components/ui/Field";
import { inputClass, primaryLinkButtonClass } from "@/components/ui/styles";
import { formatQuantity } from "@/lib/units";
import { labelShelfBottlesAction } from "./label-actions";

interface Row {
  batchId: string;
  batchCode: string;
  itemName: string;
  unit: string;
  packSize: number;
  unlabelled: number;
}

/** The tag button on a measured reagent's line: give labels to bottles that are on the shelf without one. */
export function LabelBottles({ locationId, row }: { locationId: string; row: Row }) {
  return (
    <RowFormDialog buttonLabel={`Label bottles of ${row.itemName} ${row.batchCode}`} title="Label bottles" icon="tag">
      <LabelBottlesForm locationId={locationId} row={row} />
    </RowFormDialog>
  );
}

function LabelBottlesForm({ locationId, row }: { locationId: string; row: Row }) {
  // The labels just made. Held here so the pop-up can offer to print them.
  // With each code, what that bottle holds: the person has to put the right label on each opened bottle.
  const [made, setMade] = useState<{ code: string; holds: string }[]>([]);
  const save = async (prev: FormState, formData: FormData) => {
    const result = await labelShelfBottlesAction(prev, formData);
    if (result.serials) {
      const sealed = Number(formData.get("sealed") || 0);
      const opened = String(formData.get("opened") ?? "").split(/[\s,;]+/).filter(Boolean);
      setMade(result.serials.map((code, i) => ({ code, holds: i < sealed ? "sealed, full" : `opened, ${opened[i - sealed]} ${row.unit} left` })));
    }
    return result;
  };

  if (made.length > 0) {
    const codes = made.map((m) => m.code);
    const query = `batch=${encodeURIComponent(row.batchCode)}&only=packs&serials=${codes.join(",")}`;
    return (
      <div className="flex flex-col items-start gap-4 text-sm">
        <p role="status">
          {made.length === 1 ? "1 label made" : `${made.length} labels made`} for {row.itemName}. Print now and put each
          code on the bottle listed beside it.
        </p>
        <ul className="max-h-48 w-full overflow-y-auto">
          {made.map((m) => (
            <li key={m.code}>
              <span className="font-mono font-semibold">{m.code}</span>: {m.holds}
            </li>
          ))}
        </ul>
        <SmartPrint pdfHref={`/api/labels?${query}&format=pdf`} tsplHref={`/api/labels?${query}&format=tspl`} className={primaryLinkButtonClass}>
          Print labels
        </SmartPrint>
      </div>
    );
  }

  return (
    <>
      <p className="mb-4 text-sm text-muted">
        {row.itemName}, batch {row.batchCode}: {formatQuantity(row.unlabelled)} {row.unit} has no label. A full bottle
        holds {formatQuantity(row.packSize)} {row.unit}.
      </p>
      <ActionForm action={save} submitLabel="Make labels" className="flex flex-col gap-4">
        <input type="hidden" name="batchId" value={row.batchId} />
        <input type="hidden" name="locationId" value={locationId} />
        <Field label="Sealed bottles">
          <input name="sealed" type="number" min={0} step={1} placeholder="e.g. 3" className={inputClass} />
        </Field>
        <Field label={`Left in each opened bottle (${row.unit})`}>
          <input name="opened" inputMode="decimal" placeholder="e.g. 40 65" className={inputClass} />
        </Field>
      </ActionForm>
    </>
  );
}
