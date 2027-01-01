"use client";

import { useState, type ReactNode } from "react";
import type { FormState } from "@/components/forms/form-state";
import { ghostButtonClass } from "@/components/ui/styles";
import { RequestForm, type ItemOption, type LocationOption } from "../RequestForm";
import type { EntryUnit } from "@/lib/pack-size";

interface Props {
  action: (prev: FormState, formData: FormData) => Promise<FormState>;
  items: ItemOption[];
  requestId: string;
  code: string;
  initialNote: string;
  initialLines: { itemTypeId: string; quantity: number; inPieces?: boolean; entry?: EntryUnit }[];
  /** The read-only list of items (and the note), drawn by the page. */
  children: ReactNode;
  /** Buttons that act on the saved draft (send, cancel). Hidden while editing, so unsaved changes are not sent. */
  footer?: ReactNode;
  /** The stores the draft can be moved to, and the one it asks now. */
  stores: LocationOption[];
  storeLocationId: string;
  /** Supervisors and admins can also change which location is asking. Left out for lab staff. */
  requestingOptions?: LocationOption[];
  requestingLocationId: string;
  /** Wording for a request that is already sent to the store: "request" instead of "draft". */
  noun?: "draft" | "request";
}

/**
 * A draft request shows its items as a plain list. "Edit draft" turns the list into the editor; saving or cancelling
 * goes back to the list.
 */
export function DraftItems({ action, items, requestId, code, initialNote, initialLines, children, footer, stores, storeLocationId, requestingOptions, requestingLocationId, noun = "draft" }: Props) {
  const [editing, setEditing] = useState(false);

  if (editing) {
    return (
      <RequestForm
        action={async (prev, formData) => {
          const result = await action(prev, formData);
          if (result.message && !result.error) setEditing(false);
          return result;
        }}
        submitLabel={`Save ${noun}`}
        items={items}
        stores={stores}
        defaultStoreLocationId={storeLocationId}
        requestingOptions={requestingOptions}
        defaultRequestingLocationId={requestingLocationId}
        requestId={requestId}
        code={code}
        initialNote={initialNote}
        initialLines={initialLines}
        onCancel={() => setEditing(false)}
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-medium">Items</h2>
        <button type="button" onClick={() => setEditing(true)} className={ghostButtonClass}>
          Edit {noun}
        </button>
      </div>
      {children}
      {footer}
    </div>
  );
}
