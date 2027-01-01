"use client";

import { useCallback, useState } from "react";
import { ActionForm } from "@/components/forms/ActionForm";
import { FormDialogProvider } from "@/components/forms/FormDialog";
import { Field } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { actionBarClass, ghostButtonClass, inputClass } from "@/components/ui/styles";
import { acceptsDecimals } from "@/lib/units";
import { setReorderLevelAction } from "./reorder-actions";

/** The bar above the tabs with the Set reorder level button, like the Staff Portal's inventory page. */
export function SetReorderLevel({
  locationId,
  itemName,
  itemTypeId,
  unit,
  level,
  standard,
  own,
}: {
  locationId: string;
  itemName: string;
  itemTypeId: string;
  unit: string;
  level: number;
  standard: number;
  own: boolean;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  return (
    <div className={actionBarClass}>
      <button type="button" onClick={() => setOpen(true)} className={`${ghostButtonClass} inline-flex items-center gap-2 py-2.5`}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M7 4v16M3 16l4 4 4-4M13 6h8M13 11h6M13 16h4" />
        </svg>
        Set reorder level
      </button>
      {open ? (
        <Modal title="Set reorder level" onClose={close}>
          <FormDialogProvider onSucceeded={close}>
      <p className="mb-4 text-sm text-muted">
        {itemName}, at this location only. It applies to every batch of the item here. Leave it empty to use the
        item&apos;s level ({standard}).
      </p>
      <ActionForm action={setReorderLevelAction} submitLabel="Save" resetOnSuccess={false} className="flex flex-col gap-4">
        <input type="hidden" name="itemTypeId" value={itemTypeId} />
        <input type="hidden" name="locationId" value={locationId} />
        <Field label={`Reorder level (${unit})`}>
          <input
            name="level"
            type="number"
            min={0}
            step={acceptsDecimals(unit) ? "any" : 1}
            defaultValue={own ? level : ""}
            placeholder={String(standard)}
            className={inputClass}
          />
        </Field>
      </ActionForm>
          </FormDialogProvider>
        </Modal>
      ) : null}
    </div>
  );
}
