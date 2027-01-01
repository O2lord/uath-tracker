"use client";

import { startTransition, useActionState, useRef } from "react";
import { buttonClass, ghostButtonClass, inputClass } from "@/components/ui/styles";
import { openBottleAction } from "./open-actions";

/**
 * The start-of-day step: scan a bottle to open it, so results, entries by hand and conversions come out of it. It has no
 * <form> of its own, so it can also sit inside another form (the Convert stock pop-up).
 */
export function OpenBottle() {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [state, open, pending] = useActionState(openBottleAction, {});

  const submit = () => {
    const field = input.current;
    if (!field || pending) return;
    const data = new FormData();
    data.set("code", field.value);
    // Empty the box so the next scan starts clean.
    field.value = "";
    field.focus();
    startTransition(() => open(data));
  };

  return (
    <>
      <button type="button" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()} className={ghostButtonClass}>
        Open a bottle
      </button>
      <dialog
        ref={dialog}
        aria-label="Open a bottle"
        className="m-auto w-[min(92vw,28rem)] rounded-2xl border border-line bg-surface p-4 text-sm text-ink shadow-xl backdrop:bg-black/40"
      >
        <div className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">Open a bottle</h2>
          <label className="flex flex-col gap-1">
            <span>Scan the label on the bottle. Each scan opens one bottle.</span>
            <input
              ref={input}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              className={`${inputClass} font-mono`}
              // A scanner ends with Enter: open the bottle, and never submit a form around this pop-up.
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                submit();
              }}
            />
          </label>
          {state.error ? <p role="alert" className="font-medium text-red-700">{state.error}</p> : null}
          {state.message ? <p role="status" className="font-medium">{state.message}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => dialog.current?.close()} className={ghostButtonClass}>
              Close
            </button>
            <button type="button" onClick={submit} disabled={pending} className={buttonClass}>
              Open bottle
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
