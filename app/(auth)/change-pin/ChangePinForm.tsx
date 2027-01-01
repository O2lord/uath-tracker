"use client";

import { useActionState } from "react";
import { PinInput } from "../PinInput";
import { authButtonClass } from "../auth-styles";
import { cancelChangePinAction, changePinAction, type ChangePinState } from "./actions";

const initialState: ChangePinState = {};

export function ChangePinForm() {
  const [state, formAction, pending] = useActionState(changePinAction, initialState);

  return (
    <div className="flex flex-col gap-5">
      <form action={formAction} className="flex flex-col gap-5">
        {/* A new key after each failed attempt empties the boxes. */}
        <div className="flex flex-col gap-2 text-[15px] font-semibold text-ink">
          <span>
            New PIN <span className="text-bad">*</span>
          </span>
          <PinInput key={`new-${state.attempt ?? 0}`} name="password" label="New PIN" autoFocus autoComplete="new-password" />
          <span className="text-xs font-normal text-muted">
            Exactly 6 letters or numbers. Capitals and small letters count as the same. It must be different from the PIN you signed in with.
          </span>
        </div>

        <div className="flex flex-col gap-2 text-[15px] font-semibold text-ink">
          <span>
            Type it again <span className="text-bad">*</span>
          </span>
          <PinInput key={`again-${state.attempt ?? 0}`} name="confirm" label="New PIN again" autoComplete="new-password" />
        </div>

        {state.error ? (
          <p role="alert" className="rounded-lg bg-bad-soft px-4 py-3 text-sm text-bad">
            {state.error}
          </p>
        ) : null}

        <button type="submit" disabled={pending} className={authButtonClass}>
          {pending ? "Saving..." : "Save PIN and continue"}
        </button>
      </form>

      <form action={cancelChangePinAction} className="text-center">
        <button type="submit" className="text-[15px] font-normal text-muted hover:text-ink">
          Sign out
        </button>
      </form>
    </div>
  );
}
