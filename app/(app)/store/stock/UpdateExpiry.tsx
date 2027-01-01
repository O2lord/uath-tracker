"use client";

import { ActionForm } from "@/components/forms/ActionForm";
import { RowFormDialog } from "@/components/forms/FormDialog";
import { Field } from "@/components/ui/Field";
import { inputClass } from "@/components/ui/styles";
import { updateExpiryAction } from "./expiry-actions";

export function UpdateExpiry({
  locationId,
  row,
}: {
  locationId: string;
  row: { batchId: string; batchCode: string; itemName: string; expiry: string };
}) {
  return (
    <RowFormDialog buttonLabel={`Update expiry of ${row.itemName} ${row.batchCode}`} title="Update expiry date" icon="calendar">
      <p className="mb-4 text-sm text-muted">
        {row.itemName}, batch {row.batchCode}. Current expiry: {row.expiry || "none"}. This changes it everywhere this batch is held.
      </p>
      <ActionForm action={updateExpiryAction} submitLabel="Save" resetOnSuccess={false} className="flex flex-col gap-4">
        <input type="hidden" name="batchId" value={row.batchId} />
        <input type="hidden" name="locationId" value={locationId} />
        <Field label="Expiry date">
          <input name="expiry" type="date" required defaultValue={row.expiry} className={inputClass} />
        </Field>
        <Field label="Reason">
          <textarea name="reason" rows={3} required minLength={3} maxLength={500} className={inputClass} />
        </Field>
      </ActionForm>
    </RowFormDialog>
  );
}
