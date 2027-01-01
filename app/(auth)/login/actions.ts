"use server";

import { redirect } from "next/navigation";
import { signIn } from "@/server/auth/session";
import { landingPathFor } from "@/server/auth/permissions";
import { isValidPin } from "@/server/auth/pin";

export interface LoginState {
  error?: string;
  /** The Staff ID that was typed, given back so the field is not emptied after a failed attempt. */
  staffId?: string;
  /** Changes on every failed attempt, so the form can empty the PIN boxes even when the message is the same. */
  attempt?: number;
}

let attempts = 0;

export async function loginAction(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const staffId = String(formData.get("staffId") ?? "");
  const pin = String(formData.get("pin") ?? "");
  const remember = formData.get("remember") === "on";
  const fail = (error: string): LoginState => ({ error, staffId, attempt: ++attempts });

  if (!staffId.trim()) return fail("Enter your Staff ID.");
  // A wrong-length PIN can never match, so it is refused before any database work or attempt is counted.
  if (!isValidPin(pin)) return fail("Enter your 6-character PIN.");

  const result = await signIn(staffId, pin, remember);
  if (!result.ok) return fail(result.message);

  // Someone holding a generated PIN must choose their own before anything else opens.
  redirect(result.mustChangePassword ? "/change-pin" : landingPathFor(result.role));
}
