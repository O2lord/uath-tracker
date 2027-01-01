"use client";

import Link from "next/link";
import { useActionState } from "react";
import { PinInput } from "../PinInput";
import { authButtonClass } from "../auth-styles";
import { resetPasswordWithTokenAction, type ResetPasswordState } from "./actions";

const initialState: ResetPasswordState = {};

export function ResetPasswordForm({ token }: { token: string }) {
  const [state, formAction, pending] = useActionState(resetPasswordWithTokenAction, initialState);

  if (state.done) {
    return (
      <div className="flex flex-col gap-5">
        <p role="status" className="rounded-lg bg-brand-soft px-4 py-3 text-sm text-ink">
          Your PIN has been changed. Sign in with the new PIN.
        </p>
        <Link href="/login" className={`${authButtonClass} flex items-center justify-center`}>
          Go to sign in
        </Link>
      </div>
    );
  }

  return (
    <form action={formAction} className="flex flex-col gap-5">
      <input type="hidden" name="token" value={token} />

      <div className="flex flex-col gap-2 text-[15px] font-semibold text-ink">
        <span>
          New PIN <span className="text-bad">*</span>
        </span>
        <PinInput name="password" label="New PIN" autoFocus autoComplete="new-password" />
        <span className="text-xs font-normal text-muted">Exactly 6 letters or numbers. Capitals and small letters count as the same.</span>
      </div>

      <div className="flex flex-col gap-2 text-[15px] font-semibold text-ink">
        <span>
          Type it again <span className="text-bad">*</span>
        </span>
        <PinInput name="confirm" label="New PIN again" autoComplete="new-password" />
      </div>

      {state.error ? (
        <p role="alert" className="rounded-lg bg-bad-soft px-4 py-3 text-sm text-bad">
          {state.error}
        </p>
      ) : null}

      <button type="submit" disabled={pending} className={authButtonClass}>
        {pending ? "Saving..." : "Change PIN"}
      </button>
    </form>
  );
}
