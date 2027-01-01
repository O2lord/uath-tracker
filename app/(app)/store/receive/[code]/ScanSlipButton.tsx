"use client";

import { useCallback, useState } from "react";
import { FormDialogProvider } from "@/components/forms/FormDialog";
import { Modal } from "@/components/ui/Modal";
import { buttonClass } from "@/components/ui/styles";
import { ReceiveFlow } from "../OpenReceipt";

/** The "Scan transfer slip" button and pop-up, for a transfer that has not been opened yet. */
export function ScanSlipButton({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={buttonClass}>
        Scan transfer slip
      </button>
      {open ? (
        <Modal title="Receive a transfer" wide onClose={close}>
          <FormDialogProvider onSucceeded={close}>
            <ReceiveFlow userId={userId} />
          </FormDialogProvider>
        </Modal>
      ) : null}
    </>
  );
}
