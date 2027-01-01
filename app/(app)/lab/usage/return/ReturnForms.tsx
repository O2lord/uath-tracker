"use client";

import { useRef, useState, type ReactNode } from "react";
import { ActionForm } from "@/components/forms/ActionForm";
import { FormDialogGroup } from "@/components/forms/FormDialog";
import { Select } from "@/components/ui/Dropdown";
import { Field } from "@/components/ui/Field";
import { inputClass } from "@/components/ui/styles";
import { ScanField } from "@/components/scanner/ScanField";
import { returnDefaultsAction, returnUnitAction } from "./actions";

interface Props {
  /** The page title and intro, shown on the left with the two buttons on the right. */
  header: ReactNode;
  /** Extra controls before the button (the export slot). */
  actions?: ReactNode;
  reasons: { code: string; label: string }[];
  /** Where the person is working (the app bar). Sent so the server refuses a form left open across a switch. */
  workLocationId: string;
}

function ReasonField({ reasons, hint }: { reasons: Props["reasons"]; hint: string }) {
  return (
    <Field label="Reason" tip={hint}>
      <Select
        name="reasonCode"
        ariaLabel="Reason"
        required
        placeholder="Choose a reason"
        options={reasons.map((r) => ({ value: r.code, label: r.label }))}
      />
    </Field>
  );
}

/**
 * The outcome picker. The reason only appears (and is required) when the outcome is the bad one. When the outcome is
 * the collected one, the Collection register's editable columns appear: they are optional, and a blank box keeps what
 * was recorded at issue (the location, the phone); a blank specimen is filled in from the portal later.
 */
function OutcomeAndReason({
  options,
  defaultOutcome,
  reasonOutcome,
  collectedOutcome,
  reasons,
  hint,
  filled,
}: {
  filled: Filled;
  options: { value: string; label: string }[];
  defaultOutcome: string;
  reasonOutcome: string;
  collectedOutcome: string;
  reasons: Props["reasons"];
  hint: string;
}) {
  const [outcome, setOutcome] = useState(defaultOutcome);
  // Two boxes to a row; one on a phone.
  return (
    <div className="grid items-start gap-3 sm:grid-cols-2">
      <Field label="What happened to it">
        <Select name="outcome" ariaLabel="What happened to it" required value={outcome} onChange={setOutcome} options={options} />
      </Field>
      {outcome === reasonOutcome ? <ReasonField reasons={reasons} hint={hint} /> : null}
      {outcome === collectedOutcome ? (
        <>
          <Field label="Location (optional)" tip="Where the patient is now. Blank keeps what was recorded at issue.">
            <input key={filled.serial} defaultValue={filled.location} name="patientLocation" maxLength={120} autoComplete="off" className={inputClass} />
          </Field>
          <Field label="Phone (optional)" tip="Blank keeps the number recorded at issue.">
            <input key={filled.serial} defaultValue={filled.phone} name="patientPhone" type="tel" maxLength={30} autoComplete="off" className={inputClass} />
          </Field>
          <Field label="Specimen (optional)" tip="Blank is filled in from the portal once the test is started.">
            <input name="specimen" maxLength={60} autoComplete="off" className={inputClass} />
          </Field>
        </>
      ) : null}
    </div>
  );
}

interface Filled {
  serial: string;
  location: string;
  phone: string;
}

/** The scan box and what follows from it: the location and phone are filled in once the bottle is scanned. */
function ReturnFields({ reasons }: { reasons: Props["reasons"] }) {
  const [filled, setFilled] = useState<Filled>({ serial: "", location: "", phone: "" });
  const latest = useRef("");

  async function lookUp(code: string) {
    const serial = code.toUpperCase();
    if (serial === latest.current) return;
    latest.current = serial;
    // A failed lookup only leaves the boxes blank; the return itself keeps what was recorded at issue.
    const found = await returnDefaultsAction(serial).catch(() => null);
    if (latest.current === serial) setFilled({ serial, location: found?.location ?? "", phone: found?.phone ?? "" });
  }

  return (
    <>
      <ScanField
        name="serial"
        label="Scan the bottle"
        tip="Scan the bottle, then say what happened to it. Used means a sample is inside (it goes in the Collection register and gets a day code); unused goes back in stock (where this location allows it); unusable is voided with a reason."
        autoFocus
        onCode={lookUp}
      />
      <OutcomeAndReason
        filled={filled}
        options={[
          { value: "USED", label: "Used (sample inside)" },
          { value: "UNUSED", label: "Unused and intact" },
          { value: "UNUSABLE", label: "Unusable (broken, contaminated, wrong tube...)" },
        ]}
        defaultOutcome="USED"
        reasonOutcome="UNUSABLE"
        collectedOutcome="USED"
        reasons={reasons}
        hint="Why the bottle cannot be used."
      />
    </>
  );
}

export function ReturnForms({ header, actions, reasons, workLocationId }: Props) {
  return (
    <FormDialogGroup
      bar
      header={header}
      actions={actions}
      dialogs={[
        {
          buttonLabel: "Return bottle",
          title: "Return a bottle",
          content: (
            <ActionForm action={returnUnitAction} submitLabel="Record return">
              <input type="hidden" name="locationId" value={workLocationId} />
              <ReturnFields reasons={reasons} />
              <Field label="Note (optional)">
                <input name="note" maxLength={500} className={inputClass} />
              </Field>
            </ActionForm>
          ),
        },
      ]}
    />
  );
}
