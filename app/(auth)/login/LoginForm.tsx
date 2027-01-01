"use client";

import Link from "next/link";
import { useActionState } from "react";
import { PinInput } from "../PinInput";
import { loginAction, type LoginState } from "./actions";

const initialState: LoginState = {};

// Large, soft fields and a full-width green button, matching the UATH staff portal sign-in.
const fieldClass =
  "h-12 w-full rounded-xl border border-line bg-field px-4 text-base font-normal text-ink placeholder:text-zinc-400 focus:border-brand focus:bg-surface focus:outline-none focus:ring-2 focus:ring-brand/30";

export function LoginForm() {
  const [state, formAction, pending] = useActionState(loginAction, initialState);

  return (
    <form action={formAction} className="flex flex-col gap-5">
      <label className="flex flex-col gap-2 text-[15px] font-semibold text-ink">
        <span>
          Staff ID <span className="text-bad">*</span>
        </span>
        <input
          name="staffId"
          type="text"
          autoComplete="username"
          autoCapitalize="characters"
          autoFocus
          required
          defaultValue={state.staffId ?? ""}
          placeholder="e.g. 1234 or UATH/ST/1234"
          className={`${fieldClass} font-normal`}
        />
      </label>

      <div className="flex flex-col gap-2 text-[15px] font-semibold text-ink">
        <span id="pin-label">
          PIN <span className="text-bad">*</span>
        </span>
        {/* A new key after each failed attempt empties the boxes; the Staff ID above is kept. */}
        <PinInput key={state.attempt ?? 0} name="pin" label="PIN" autoComplete="current-password" />
      </div>

      <div className="flex items-center justify-between gap-3">
        <label className="flex cursor-pointer items-center gap-3 text-[15px] font-normal text-ink">
          <input
            name="remember"
            type="checkbox"
            className="h-5 w-5 rounded-md border-line accent-[var(--brand)]"
          />
          Keep me logged in
        </label>
        <span
          title="Stay signed in on this device for 30 days. Only tick this on your own computer."
          aria-label="Stay signed in on this device for 30 days. Only tick this on your own computer."
          className="flex h-6 w-6 cursor-help items-center justify-center rounded-full border border-zinc-400 text-xs font-normal text-muted"
        >
          i
        </span>
      </div>

      {state.error ? (
        <p role="alert" className="rounded-lg bg-bad-soft px-4 py-3 text-sm text-bad">
          {state.error}
        </p>
      ) : null}

      <div className="text-center">
        <Link href="/forgot-password" className="text-[15px] font-normal text-muted hover:text-ink">
          Forgot PIN?
        </Link>
      </div>

      <button
        type="submit"
        disabled={pending}
        className="h-12 w-full rounded-xl bg-brand text-base font-medium text-brand-ink transition hover:brightness-95 disabled:opacity-60"
      >
        {pending ? "Signing in..." : "Log In"}
      </button>
    </form>
  );
}
