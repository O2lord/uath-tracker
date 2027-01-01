"use client";

import { useState, useTransition } from "react";
import { Modal } from "@/components/ui/Modal";
import { buttonClass, ghostButtonClass } from "@/components/ui/styles";
import { resetPasswordAction } from "./actions";

/**
 * "Reset PIN" for an existing account. There is nothing to type: the server makes a 6-character PIN,
 * sets it, and it appears here once for the admin to pass on. The old PIN stops working straight away.
 */
export function ResetPasswordButton({ userId, staffId }: { userId: string; staffId: string }) {
  const [pending, startTransition] = useTransition();
  const [password, setPassword] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  function reset() {
    setError(null);
    startTransition(async () => {
      const formData = new FormData();
      formData.set("id", userId);
      const result = await resetPasswordAction({}, formData);
      if (result.password) {
        setCopied(false);
        setPassword(result.password);
      } else {
        setError(result.error ?? "Could not reset the PIN.");
      }
    });
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false); // The PIN is on screen to read out or type; copying is only a convenience.
    }
  }

  return (
    <>
      {/* It sits in the form's button row, so the explanation and any error wrap onto their own lines below it. */}
      <button type="button" onClick={reset} disabled={pending} className={buttonClass}>
        {pending ? "Resetting…" : "Reset PIN"}
      </button>
      <p className="order-last w-full text-sm text-zinc-500">
        Reset PIN makes a new 6-character PIN for this person. Their current PIN stops working immediately.
      </p>
      {error ? (
        <p role="alert" className="order-last w-full text-sm text-red-600">
          {error}
        </p>
      ) : null}

      {password ? (
        <Modal title="New PIN" narrow onClose={() => setPassword(null)} closeButton={false}>
          <p className="text-sm leading-relaxed">
            The PIN for <strong>{staffId}</strong> has been reset. Give them this PIN in private. It is not shown
            again.
          </p>
          <div className="mt-4 select-all rounded-lg border border-line bg-field px-4 py-3 text-center font-mono text-xl tracking-wider">
            {password}
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" onClick={() => copy(password)} className={`${ghostButtonClass} py-2`}>
              {copied ? "Copied" : "Copy PIN"}
            </button>
            <button type="button" onClick={() => setPassword(null)} className={buttonClass}>
              Done
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
