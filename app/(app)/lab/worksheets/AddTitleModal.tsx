"use client";

import { useState, useTransition } from "react";
import { Modal } from "@/components/ui/Modal";
import { buttonClass, ghostButtonClass, inputClass, warnCalloutClass } from "@/components/ui/styles";
import { MAX_TITLE_LENGTH } from "@/lib/worksheets";
import { addTitleAction } from "./actions";

interface Props {
  workLocationId: string;
  onAdded: (name: string) => void;
  onClose: () => void;
}

/** The pop-up behind "Add title" in the title dropdown: just a name. Duty times are set in Settings. */
export function AddTitleModal({ workLocationId, onAdded, onClose }: Props) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  const save = () => {
    if (saving || !name.trim()) return;
    setError(null);
    startSaving(async () => {
      try {
        const r = await addTitleAction({ name, locationId: workLocationId });
        if (r.ok) onAdded(r.name);
        else setError(r.error);
      } catch {
        setError("Could not add the title just now. Check your connection and try again.");
      }
    });
  };

  return (
    <Modal title="Add title" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            save();
          }}
          maxLength={MAX_TITLE_LENGTH}
          placeholder="e.g. Call"
          aria-label="Title"
          autoComplete="off"
          className={`${inputClass} w-full`}
        />
        {error ? (
          <p role="alert" className={warnCalloutClass}>
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={save} disabled={saving || !name.trim()} className={`${buttonClass} disabled:opacity-60`}>
            {saving ? "Adding..." : "Add title"}
          </button>
          <button type="button" onClick={onClose} className={`${ghostButtonClass} py-2`}>
            Cancel
          </button>
        </div>
      </div>
    </Modal>
  );
}
